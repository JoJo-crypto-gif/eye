SELECT 'CREATE DATABASE eye_clinic_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'eye_clinic_test')\gexec
