CREATE DATABASE IF NOT EXISTS ninghutong_experience CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE USER IF NOT EXISTS 'ninghutong_experience'@'localhost' IDENTIFIED BY RANDOM PASSWORD;
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON ninghutong_experience.* TO 'ninghutong_experience'@'localhost';
