# Auth0 setup for local AlgoSense

This guide configures browser login and role-based access for the backend running
through Docker Compose. Copy the six environment templates first, as explained in
[README-easy.md](../README.md#2-create-your-environment-files).

The backend uses Auth0 Authorization Code + PKCE and OpenID Connect. Auth0 handles
the login page and issues tokens. The backend manages an encrypted HttpOnly
session cookie, validates the session's access token, and checks API permissions.

## 1. Create an Auth0 tenant and application

Sign in to the [Auth0 Dashboard](https://manage.auth0.com/) and create or select
your development tenant.

Under **Applications > Applications**, create an application named, for example,
`AlgoSense Local`, and choose **Regular Web Application**. Enable a connection for
it, such as the Auth0 email/password database connection. Create a test user with
an email address, or allow signup through that connection.

In the application's settings, configure:

| Setting | Local value |
| --- | --- |
| Allowed Callback URLs | `http://localhost:3001/auth/callback` |
| Allowed Logout URLs | `http://localhost:5173` |
| Token Endpoint Authentication Method | **Basic**, matching the installed backend SDK's `client_secret_basic` default |

Ensure the **Authorization Code** and **Refresh Token** grant types are enabled
in the application's advanced settings. Save your changes.

Copy its **Domain**, **Client ID**, and **Client Secret** for step 5. Use the domain
shown in your tenant; it may include a region, such as `.us.auth0.com`.

The frontend uses the backend's login routes and cookie. Its browser code does not
need the backend client secret. See the [Auth0 Express integration](https://github.com/auth0/express-openid-connect)
and [client authentication reference](https://auth0.com/docs/api/authentication).

## 2. Register the REST API

Under **Applications > APIs**, create an API:

| Setting | Example value |
| --- | --- |
| Name | `AlgoSense REST API` |
| Identifier | `https://api.algosense.local` |
| Signing algorithm | **RS256** |

The Identifier becomes `AUDIENCE`. It is an identifier, not a URL that Auth0 needs
to visit. The issuer, audience, and signing algorithm must match the verifier.
[Auth0 API settings](https://auth0.com/docs/get-started/apis/api-settings).

In that API's settings, enable:

- **Enable RBAC**.
- **Add Permissions in the Access Token**. AlgoSense reads the `permissions` claim
  for REST route authorization.
- **Allow Offline Access**, so the login request's `offline_access` scope can
  obtain a refresh token.

Save the settings. If your tenant's API access policy requires application
authorization, allow your Regular Web Application to request user access to this
API. This is a user login flow, not a client-credentials machine account.

References: [RBAC settings](https://auth0.com/docs/get-started/apis/enable-role-based-access-control-for-apis)
and [refresh tokens](https://auth0.com/docs/secure/tokens/refresh-tokens).

## 3. Create permissions and assign roles

Add these permissions on the REST API's **Permissions** tab:

```text
view:self
delete:self
update:self
view:self-submission
view:partial-problem
create:submission
```

Create a role such as **`algosense-user`**, grant it these API permissions, and
assign it to your test user under **User Management > Users**.

For an administrator, create the role **`algosense-admin`**. Grant it the user
permissions above and the following admin permissions:

```text
view:problem
update:problem
create:problem
delete:problem
view:user
update:user
delete:user
view:submission
update:submission
delete:submission
```

Assign the administrator role only to users who should manage the application.
The role name `algosense-admin` is checked by the backend when it creates a local
user profile. API access also requires the permissions; a role name alone does
not grant them. The source of permission names is
[app-services.ts](../src/config/app-services.ts).

Assign the admin role before that user's first AlgoSense login. For an existing
user, the current database profile upsert preserves the stored role, so changing
Auth0 roles does not automatically rewrite that local field. Manage the local
role through authorized administration as well when promoting an existing account.

## 4. Add the token claims the backend expects

Create a **Login / Post Login Action** in Auth0. This Action adds the roles used
by browser login and the profile claims used by MCP:

```javascript
exports.onExecutePostLogin = async (event, api) => {
  const namespace = "https://algosense.com";
  const roles = event.authorization?.roles ?? [];

  api.idToken.setCustomClaim(`${namespace}/roles`, roles);
  api.accessToken.setCustomClaim(`${namespace}/roles`, roles);
  api.accessToken.setCustomClaim(`${namespace}/email`, event.user.email ?? "");
  api.accessToken.setCustomClaim(
    `${namespace}/email_verified`,
    event.user.email_verified === true,
  );
  api.accessToken.setCustomClaim(
    `${namespace}/name`,
    event.user.given_name || event.user.name || event.user.nickname || "User",
  );
  api.accessToken.setCustomClaim(
    `${namespace}/is_new_user`,
    event.stats?.logins_count ?? 0,
  );
};
```

Deploy the Action, add it to the **Login flow**, and apply the flow changes. Both
deployment and attachment to the flow are needed. Keep the claim namespace exactly
as shown: the current backend reads those names directly.

The ID token's standard `email` claim comes from the requested `email` scope; use
a connection that provides it. The custom `is_new_user` claim carries Auth0's
login count, despite its name. It is used by the current MCP registration path.
It does not indicate whether a user exists in the AlgoSense database.

References: [custom claims](https://auth0.com/docs/secure/tokens/json-web-tokens/create-custom-claims)
and [Auth0 login-count behavior](https://support.auth0.com/center/s/article/How-logins-count-work).

## 5. Fill in your local environment files

In `env/.env.application`, set these values, replacing the placeholders:

```dotenv
ISSUER_BASE_URL=https://YOUR-TENANT.us.auth0.com/
AUDIENCE=https://api.algosense.local
CLIENT_ID=YOUR_REGULAR_WEB_APPLICATION_CLIENT_ID
API_PUBLIC_URL=http://localhost:3001
FRONTEND_ORIGIN=http://localhost:5173
MCP_PUBLIC_URL=http://localhost:3000/mcp
MCP_RESOURCE_HOST=localhost
```

In `env/.env.application.secrets`:

```dotenv
CLIENT_SECRET=YOUR_REGULAR_WEB_APPLICATION_CLIENT_SECRET
SESSION_SECRET=YOUR_OWN_RANDOM_SESSION_SECRET
```

`SESSION_SECRET` is separate from the Auth0 client secret. Generate a random value
of at least 32 characters. For example, this Docker command generates a 64-character
value without needing Node.js installed on your computer:

```sh
docker run --rm node:24-bookworm-slim node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Copy the output into `SESSION_SECRET`. Keep it consistent across API instances
that need to accept the same session cookies. Changing it invalidates existing
application sessions.

Keep `NODE_ENV=development` in `env/.env.database` for localhost HTTP and
`LOAD_TEST=false` in the application and worker files. Production uses secure
cookies and requires HTTPS. The uppercase `CLIENTID`, `CLIENTSECRET`, and `DOMAIN`
load-test settings are different from normal login credentials and are not needed
for this setup.

Environment files use raw `KEY=value` entries. Do not add quotes around values,
and do not commit credentials.

## 6. Verify browser login

Return to the [Compose startup instructions](../README-easy.md#3-start-the-backend)
and start the backend. Start your frontend separately if you want the redirect
destination at `http://localhost:5173` to display a page.

1. Open `http://localhost:3001/auth/login` in your browser.
2. Sign in with the user whose role you assigned.
3. Auth0 returns to `/auth/callback`, and the backend creates or finds the local
   user and redirects to `FRONTEND_ORIGIN`.
4. In the same browser, open `http://localhost:3001/auth/session` and check that
   `authenticated` is `true`.
5. Sign out through `http://localhost:3001/auth/logout`.

If the frontend is not running, its page may fail to load after login. You can
still visit `/auth/session` on the API to verify the session. After changing
roles or permissions, log out and log in again to obtain fresh tokens.

For frontend requests, send the session cookie:

```javascript
fetch("http://localhost:3001/problem/all?page=1&perPage=10", {
  credentials: "include",
});
```

For POST, PUT, PATCH, and DELETE requests, also send `X-CSRF-Protection: 1` from
the configured frontend origin. Set `Content-Type: application/json` when sending
JSON. These checks are enforced by the backend in addition to authentication.

## 7. Additional setup for MCP clients

You can skip this section if you only want the browser/REST interface. MCP has
its own bearer-token authentication and does not use the browser session cookie.

For the default local setup:

1. Create a second Auth0 API with Identifier **`http://localhost:3000/mcp`** and
   **RS256** signing. Keep the REST `AUDIENCE` unchanged.
2. Add **`mcp:connect`** and the relevant user permissions from step 3 to this API.
   Enable RBAC and permission claims, and grant these MCP API permissions to
   the appropriate roles.
3. Register/configure the OAuth application used by your chosen MCP client.
   Its redirect URI must match that client's callback, which can differ from the
   backend browser callback. Use Authorization Code + PKCE for a public client;
   keep the backend Regular Web Application's client secret private.
4. Configure that client to request the MCP audience and `mcp:connect`, together
   with any required tool scopes. If it needs refresh tokens, enable offline
   access and refresh-token support for its API/application as well.
5. Keep the Post Login Action from step 4 attached so MCP access tokens include
   the namespaced roles, email, verified-email flag, name, and login-count claims.
6. Complete browser login through `/auth/login` once first. This creates the
   local user even when the Auth0 account has logged in before; the current MCP
   first-login shortcut alone does not establish that the local user exists.

The verifier currently constructs its audience from
`http://MCP_RESOURCE_HOST:MCP_PORT/mcp`. Changing `MCP_PUBLIC_URL` alone does not
change that expected audience. This guide uses the matching localhost defaults.
An MCP client running on another machine needs a reachable server URL and
matching authorization settings; its own localhost is not your computer.

## Common setup errors

| Problem | What to check |
| --- | --- |
| Callback URL mismatch | Include `/auth/callback` and use the API port 3001 |
| Client authentication fails | Copy the Regular Web Application's credentials and match the Basic token-endpoint method |
| API refuses a valid login | Match the REST audience and issuer exactly |
| Protected routes deny access | Enable permission claims, assign the API permissions to the user's role, and log in again |
| Administrator appears as a normal user | Check the `algosense-admin` role and the Action's namespaced ID-token roles claim |
| Session is not retained on localhost HTTP | Keep local `NODE_ENV=development` and use one hostname consistently |
| Browser writes return a CSRF error | Match `FRONTEND_ORIGIN` and send `X-CSRF-Protection: 1` |
| Session expires and cannot refresh | Enable API offline access and the application's Refresh Token grant |

See [session configuration](../src/infrastructure/api/express/middlewares/auth/session.ts),
[permission checks](../src/infrastructure/api/express/middlewares/auth/authorization.ts),
and [MCP token verification](../src/infrastructure/utils/auth/auth0/mcpAuth.ts) for
the behavior these instructions configure.
