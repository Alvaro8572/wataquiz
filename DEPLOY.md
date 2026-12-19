# WATAQUIZ
# 1. Copiá los .env.example a .env y rellená con tus propias claves (no compartas estos archivos).
#    cp apps/client/.env.example apps/client/.env.local
#    cp apps/server/.env.example apps/server/.env
#
# 2. Instalá dependencias:
#    pnpm install
#
# 3. Ejecutá la migración en Supabase (desde tu consola SQL o supabase CLI):
#    psql -f apps/server/migrations/0001_initial.sql
#
# 4. Dev local:
#    pnpm dev
#
# 5. Deploy en Render:
#    pusheá a GitHub, conectá el repo en Render, agregá las variables de entorno del server
#    y del client, y desplegá.
