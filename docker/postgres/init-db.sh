#!/bin/sh
set -eu

APP_USER="${POSTGRES_APP_USER:-eye_clinic_app}"
APP_PASSWORD="${POSTGRES_APP_PASSWORD:-eye_clinic_app_dev}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  SELECT 'CREATE DATABASE eye_clinic_test'
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'eye_clinic_test')\gexec

  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_USER}') THEN
      EXECUTE format(
        'CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
        '${APP_USER}',
        '${APP_PASSWORD}'
      );
    END IF;
  END
  \$\$;

  GRANT CONNECT ON DATABASE eye_clinic TO "${APP_USER}";
  GRANT CONNECT ON DATABASE eye_clinic_test TO "${APP_USER}";
EOSQL
