#!/usr/bin/env bash
set -euo pipefail
umask 022

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_dir=$(cd -- "$script_dir/.." && pwd)
app_root=/opt/ninghutong-experience
credential_file=/etc/ninghutong/experience.env
unit_name=ninghutong-experience.service
unit_file="/etc/systemd/system/$unit_name"
nginx_site=/etc/nginx/conf.d/ninghutong-experience.conf
loopback_origin=http://127.0.0.1:17863
probe_retries=25
probe_delay=1
stage=
setup_tmp=

die() { printf '%s\n' "$*" >&2; exit 1; }
valid_release() { [[ "$1" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$ ]]; }

cleanup_stage() {
    if [[ -n "$stage" && -d "$stage" && ! -L "$stage" ]]; then
        local resolved releases
        resolved=$(realpath -- "$stage")
        releases=$(realpath -- "$app_root/releases")
        [[ "$resolved" == "$releases"/.stage-* ]] && rm -rf -- "$resolved"
    fi
    stage=
}

cleanup() {
    cleanup_stage
    if [[ -n "$setup_tmp" ]]; then
        rm -f -- "$setup_tmp/nginx.conf" "$setup_tmp/service"
        rmdir -- "$setup_tmp"
    fi
}

lock() {
    mkdir -p -m 0755 -- "$app_root" "$app_root/releases"
    exec 9>"$app_root/.release.lock"
    flock -n 9 || die '另一个体验版操作正在执行。'
}

expect_same_or_missing() {
    local candidate=$1 destination=$2
    if [[ -e "$destination" || -L "$destination" ]]; then
        [[ -f "$destination" && ! -L "$destination" ]] && cmp -s -- "$candidate" "$destination" \
            || die "已有不同配置，请先核对 $destination"
    fi
}

prepare_service() {
    local mysql_unit=$1
    setup_tmp=$(mktemp -d "$app_root/.setup-XXXXXXXX")
    node "$script_dir/experience-tools.mjs" unit "$mysql_unit" > "$setup_tmp/service"
    expect_same_or_missing "$setup_tmp/service" "$unit_file"
    expect_same_or_missing "$script_dir/experience-start.sh" "$app_root/start.sh"
}

install_service() {
    if ! id ninghutong-exp >/dev/null 2>&1; then
        useradd --system --user-group --home-dir /nonexistent --shell /usr/sbin/nologin ninghutong-exp
    fi
    install -m 0644 "$setup_tmp/service" "$unit_file"
    install -m 0755 "$script_dir/experience-start.sh" "$app_root/start.sh"
    systemctl daemon-reload
}

require_no_public_proxy() {
    [[ ! -e "$nginx_site" && ! -L "$nginx_site" ]] || die "已存在体验版公网代理配置，请先核对 $nginx_site"
}

setup_private() {
    require_no_public_proxy
    prepare_service "$1"
    install_service
    printf '%s\n' '体验版回环服务已配置。'
}

setup() {
    local host=$1 chain=$2 key=$3 mysql_unit=$4 output
    [[ -f "$chain" && -r "$chain" && -f "$key" && -r "$key" ]] || die '请提供目标机上已有的 HTTPS 证书和私钥。'
    command -v nginx >/dev/null || die '请先安装 Nginx。'
    prepare_service "$mysql_unit"
    node "$script_dir/experience-tools.mjs" nginx "$host" "$chain" "$key" > "$setup_tmp/nginx.conf"
    expect_same_or_missing "$setup_tmp/nginx.conf" "$nginx_site"
    install_service
    local created_site=false
    if [[ ! -f "$nginx_site" ]]; then
        install -m 0644 "$setup_tmp/nginx.conf" "$nginx_site"
        created_site=true
    fi
    if ! output=$(nginx -t 2>&1) || [[ "$output" == *"conflicting server name \"$host\""* ]] \
        || ! systemctl reload nginx; then
        if "$created_site"; then rm -f -- "$nginx_site"; fi
        [[ -z "$output" ]] || printf '%s\n' "$output" >&2
        die '体验版 HTTPS 站点未通过检查。'
    fi
    printf '%s\n' '体验版运行账号、systemd 服务和 HTTPS 站点已配置。'
}

stage_release() {
    local target="$app_root/releases/$1" source_hash entry
    [[ ! -L "$target" ]] || die '版本目录不能是符号链接。'
    stage=$(mktemp -d "$app_root/releases/.stage-XXXXXXXX")
    mkdir -- "$stage/server" "$stage/scripts"
    cp -- "$source_dir/package.json" "$source_dir/package-lock.json" "$stage/"
    for entry in "$source_dir"/server/*.mjs; do
        [[ "$entry" == *.test.mjs ]] || cp -- "$entry" "$stage/server/"
    done
    cp -R -- "$source_dir/web-admin" "$stage/"
    cp -- "$source_dir"/scripts/*.mjs "$stage/scripts/"
    [[ -f "$stage/server/index.mjs" && -f "$stage/web-admin/index.html" ]] || die '待发布工程缺少服务入口或后台页面。'
    [[ -z "$(find "$stage" -type l -print -quit)" ]] || die '待发布内容包含符号链接。'
    source_hash=$(cd -- "$stage" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum)
    if [[ -e "$target" ]]; then
        [[ -f "$target/.source-sha256" && "$(< "$target/.source-sha256")" == "$source_hash" ]] \
            || die '此版本号已对应另一份代码，请使用新版本号。'
    else
        printf '%s\n' "$source_hash" > "$stage/.source-sha256"
        (cd -- "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
        chmod 0755 -- "$stage"
        mv -T -- "$stage" "$target"
    fi
    cleanup_stage
}

ready() {
    node "$script_dir/experience-tools.mjs" "$2" "$loopback_origin" "$1" >/dev/null 2>&1
}

restart_and_wait() {
    local target=$1 probe=$2 attempt
    systemctl restart "$unit_name" || return 1
    for ((attempt = 1; attempt <= probe_retries; attempt++)); do
        if ready "$target" "$probe"; then return 0; fi
        sleep "$probe_delay"
    done
    return 1
}

write_current() {
    local pending
    pending=$(mktemp "$app_root/.current-XXXXXXXX") || return 1
    if ! printf '%s\n' "$1" > "$pending" || ! chmod 0644 "$pending" || ! mv -Tf -- "$pending" "$app_root/current"; then
        rm -f -- "$pending"
        return 1
    fi
}

run_release() {
    local operation=$1 target=$2 previous= probe=probe ready_label=启动检查
    trap cleanup EXIT
    if [[ "$operation" == *-private ]]; then
        require_no_public_proxy
        operation=${operation%-private}
        probe=probe-private
        ready_label=回环启动检查
    fi
    valid_release "$target" || die '版本号仅接受字母、数字、点、横线和下划线，且必须以字母或数字开头。'
    mkdir -p -m 0755 -- "$app_root/releases"
    if [[ -e "$app_root/current" || -L "$app_root/current" ]]; then
        [[ -f "$app_root/current" && ! -L "$app_root/current" ]] || die '当前版本记录不可用。'
        read -r previous < "$app_root/current"
        valid_release "$previous" && [[ -f "$app_root/releases/$previous/.source-sha256" ]] || die '当前版本记录不完整。'
    fi
    if [[ "$operation" == deploy ]]; then stage_release "$target"; fi
    [[ -d "$app_root/releases/$target" && ! -L "$app_root/releases/$target" \
        && -f "$app_root/releases/$target/.source-sha256" ]] || die '未找到可用的目标版本。'
    if [[ "$previous" == "$target" ]] && ready "$target" "$probe"; then
        systemctl enable "$unit_name" >/dev/null
        printf '%s\n' "体验版当前已运行 $target，已通过$ready_label。"
        return
    fi
    write_current "$target" || die '无法切换体验版版本。'
    if restart_and_wait "$target" "$probe" && systemctl enable "$unit_name" >/dev/null; then
        printf '%s\n' "体验版 $target 已通过$ready_label。"
        return
    fi
    if [[ -n "$previous" && "$previous" != "$target" ]]; then
        if write_current "$previous" && restart_and_wait "$previous" "$probe"; then
            die "体验版 $target 未通过检查，已恢复 $previous。"
        fi
        die "体验版 $target 未通过检查，上一版本也未恢复健康。请检查服务日志与数据库版本。"
    elif [[ -z "$previous" ]]; then
        if systemctl stop "$unit_name" && rm -f -- "$app_root/current"; then
            die "体验版 $target 未通过检查，已停止首次发布的服务。"
        fi
        die "体验版 $target 未通过检查，请检查首次发布的服务状态。"
    fi
    die "当前版本 $target 未通过检查，请查看服务日志。"
}

main() {
    [[ "$(uname -s)" == Linux && "$EUID" == 0 ]] || die '请在目标 Linux 主机上以管理员权限运行。'
    export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
    [[ "$(node --version)" == v24.* ]] || die '请安装系统服务可用的 Node.js 24。'
    command -v flock >/dev/null && command -v systemctl >/dev/null || die '目标主机缺少 flock 或 systemd。'
    case "${1:-}" in
        setup) [[ $# -eq 4 || $# -eq 5 ]] || die '用法：experience.sh setup <域名> <证书> <私钥> [MySQL 服务名]' ;;
        setup-private) [[ $# -le 2 ]] || die '用法：experience.sh setup-private [MySQL 服务名]' ;;
        deploy|rollback|deploy-private|rollback-private) [[ $# -eq 2 ]] || die '用法：experience.sh deploy|rollback|deploy-private|rollback-private <版本号>' ;;
        *) die '用法：experience.sh setup|setup-private|deploy|rollback|deploy-private|rollback-private ...' ;;
    esac
    trap cleanup EXIT
    lock
    case "$1" in
        setup) setup "$2" "$3" "$4" "${5:-mysql.service}"; return ;;
        setup-private) setup_private "${2:-mysql.service}"; return ;;
    esac
    [[ -f "$credential_file" && ! -L "$credential_file" && "$(stat -c '%u:%a' "$credential_file")" =~ ^0:(400|600)$ ]] \
        || die "请在目标主机上配置仅 root 可读的 $credential_file"
    [[ -f "$unit_file" ]] || die '请先运行 setup 或 setup-private。'
    run_release "$@"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
