# Legal Game ⚖️

Juego de votación en vivo con la interfaz de Album Corp. Las preguntas se leen en voz alta,
el host abre una ronda y cada jugador vota desde su celular por una persona de la lista.
Los resultados se ven en vivo y cada ronda es independiente (no hay ranking acumulado).

- `/` — pantalla del jugador (anónimo, 1 voto por dispositivo y ronda)
- `/host` — panel del host (con PIN): abrir/cerrar rondas, crear participantes (nombre + foto), reiniciar

## Stack
Vite + JS vanilla + Supabase (tablas `lg_*` dentro del proyecto de Album Corp) + Vercel.

## Puesta en marcha
1. Ejecutar `supabase/schema.sql` en el SQL Editor de Supabase (cambiando antes el PIN del final).
2. `cp .env.example .env` y poner `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.
3. `npm install && npm run dev`

## Deploy en Vercel
Importar el repo, framework Vite, y agregar las dos variables `VITE_SUPABASE_*` en el proyecto.
