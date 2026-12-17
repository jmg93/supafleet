# Contexto del proyecto: adaptación de Supafleet

Estamos adaptando el proyecto upstream `arunrajiah/supafleet` para utilizarlo como plataforma de administración de múltiples instancias Supabase independientes.

## Origen y trazabilidad

- Repositorio upstream: https://github.com/arunrajiah/supafleet
- Commit de partida: `963662c6eab00401cf2270d2df71f51fc18207ba`
- Versión upstream: `0.1.0`
- Este repositorio es un fork y debe conservar la trazabilidad del upstream.
- No actualizar automáticamente dependencias, imágenes ni versiones upstream.

## Infraestructura de destino

- OCI Always Free compatible, Ubuntu 24.04 ARM64.
- Docker ya instalado y operativo.
- Arquitectura ARM64 (`linux/arm64`).
- PostgreSQL general independiente: `postgres:18.7`. No modificarlo ni reutilizarlo para Supafleet.
- Supafleet utilizará su propio PostgreSQL Supabase: `supabase/postgres:15.8.1.085`.
- Persistencia en `/srv/supafleet`.
- Dominio: `<DOMAIN>`.
- Cada tenant tendrá una URL `https://<tenant>.<DOMAIN>`.
- DNS administrado por Vercel.
- Caddy terminará TLS mediante DNS-01 con el plugin DNS de Vercel.
- Nginx será el proxy interno de los servicios de cada tenant.
- El panel administrativo será accesible exclusivamente por Tailscale.
- IP Tailscale del servidor: `<TAILSCALE_SERVER_IP>`.
- El panel utilizará el socket Docker del host. Esto implica privilegios muy elevados y requiere proteger estrictamente su acceso.

## Objetivos de la adaptación

1. Corregir problemas de autenticación, sesiones y cookies.
2. Proteger el archivo de estado `.multidb/state.json`.
3. Validar rigurosamente nombres de tenants, URLs y rutas.
4. Evitar eliminación de archivos fuera de los directorios permitidos.
5. Implementar manejo seguro de errores y rollback en la creación de tenants.
6. Evitar exposición innecesaria de secretos mediante APIs.
7. Mantener las funcionalidades administrativas necesarias.
8. Corregir la propagación de HTTPS desde Caddy hacia Nginx y los servicios Supabase.
9. Separar el acceso público de los tenants del acceso privado al panel.
10. Mantener compatibilidad con ARM64 y las versiones upstream auditadas.

## Restricciones obligatorias

- No ejecutar operaciones contra servidores reales.
- No ejecutar `docker compose up`, `down`, `build` ni operaciones destructivas.
- No modificar configuraciones externas al repositorio.
- No introducir secretos reales ni valores de `.env`.
- No modificar el PostgreSQL general.
- No introducir imágenes con etiquetas mutables cuando exista un digest validado.
- No cambiar versiones de servicios sin autorización.
- No eliminar funcionalidades upstream sin justificarlo.
- No realizar refactorizaciones ajenas a los objetivos.
- No ocultar errores ni utilizar mecanismos inseguros para hacer pasar pruebas.

## Método de trabajo

Antes de modificar cada componente:

1. Inspeccionar el código existente y sus dependencias.
2. Explicar los problemas encontrados.
3. Proponer los cambios concretos.
4. Implementar solamente los cambios relacionados con la tarea.
5. Ejecutar pruebas estáticas y unitarias disponibles.
6. Informar archivos modificados, resultados y limitaciones.

No asumir que una prueba pasó si no se ejecutó.

El resultado debe ser mantenible, reproducible y fácil de integrar posteriormente en el repositorio de infraestructura.