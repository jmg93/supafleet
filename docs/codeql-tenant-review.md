# Tenant CodeQL review

This review describes the 14 alerts reported on PR #1 at commit `c626078`.
The original alert locations below refer to that commit, not necessarily the
current line numbers. The complete CodeQL flow traces were not available in
this review; a new analysis is required to determine whether alerts remain.

| Alert | Data flow and assessment |
| --- | --- |
| `db.ts:17`, SQL | A tenant name is converted to a database identifier. Create now validates the identifier at the database boundary and uses `pg.escapeIdentifier`; PostgreSQL does not accept a bind parameter for an identifier. |
| `db.ts:33`, SQL | Drop uses the same boundary validation and identifier quoting. The separate `datname` value query remains parameterized. |
| `nginx.ts:83`, path | The creation name may originate in an authenticated request. The writer now validates it, constrains the resulting name beneath `conf.d`, checks directory components and creates the file exclusively. |
| `nginx.ts:88`, path (two alerts) | The deletion name may originate in a dynamic route. The remover now uses the same validation, containment and symlink checks before unlinking. |
| `nginx.ts:83`, network data to file | The generated Nginx file necessarily contains the tenant name. It is allowlisted; the configured domain is also validated as DNS labels. No request supplies an arbitrary Nginx configuration. |
| `tenant.ts:112`, `:116`, `:117`, `:126`, paths | These directory/file checks are reached by tenant operations. Names are allowlisted, constructed paths are constrained, and existing components are checked with `lstat`. |
| `tenant.ts:220`, path | The new tenant directory is under the validated tenant root, and config creation uses exclusive mode and permissions 0600. |
| `tenant.ts:258`, path | Rollback removes only a directory recorded as newly created and checks its components first; failures or uncertain Docker/Nginx outcomes preserve data. |
| `tenant.ts:218`, network data to file | The configuration must persist the validated tenant name and site URL alongside internally generated credentials. The destination is bounded and exclusively created; the URL must match the configured tenant domain and allowed scheme. |
| `ContainerActions.tsx:51`, file data to network | Previously the request path used `cfg.name` read from the tenant configuration. The page now passes the route name, which `readTenantConfig` validates and checks against the file; the body contains only an action and optional service, not file contents or credentials. |

These are not guarantees against an attacker who can replace filesystem parents
concurrently. Checks and subsequent operations still resolve pathnames, and
Node 20 does not provide the necessary descriptor-relative APIs to eliminate
that race. Restrict write access to the project directory and its ancestors;
H3 and the related filesystem isolation condition remain pending. Windows also
does not provide equivalent `O_NOFOLLOW` behavior. No CodeQL alerts are
suppressed, and passing unit tests alone does not establish CodeQL results or
the safety of a hostile filesystem.

The shared imgproxy storage mount is configured read-only. On an ephemeral
GitHub-hosted Linux runner, `tests/h3-imgproxy.sh` checks the Compose setting
and is intended to verify that imgproxy can transform a local image while its
storage mount denies writes. This test must pass in Actions before its runtime
behavior is considered validated. The mount does not prevent host processes or
other authorized writers from replacing paths. Tenant Storage mounts remain
writable. H3 remains open until filesystem operations and the Docker
bind-mount boundary are protected and verified.
imgproxy can still read the shared Storage tree; this mount does not provide
per-tenant read isolation. The admin retains its project mount and Docker
socket, so a compromised admin or a privileged host process remains trusted.

Until that work is complete, tenant listing, creation, deletion, restart and
upgrade through the admin and the tenant shell scripts fail closed. Existing
tenant containers and their Storage services are not stopped by this change.
The lockout is unconditional: it must not be bypassed merely by repeating
pathname checks. Tests of the older tenant logic mock the lockout and do not
establish filesystem safety.
