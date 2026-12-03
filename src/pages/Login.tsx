import { ArrowUpRight } from "lucide-react";

function getOAuthUrl() {
  const kimiAuthUrl = import.meta.env.VITE_KIMI_AUTH_URL;
  const appID = import.meta.env.VITE_APP_ID;
  const redirectUri = `${window.location.origin}/api/oauth/callback`;
  const state = btoa(redirectUri);
  const url = new URL(`${kimiAuthUrl}/api/oauth/authorize`);
  url.searchParams.set("client_id", appID);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "profile");
  url.searchParams.set("state", state);
  return url.toString();
}

export default function Login() {
  const keycloakMode = import.meta.env.VITE_AUTH_MODE === "keycloak";
  return (
    <main className="login-page">
      <section className="login-ledger" aria-labelledby="login-title">
        <div className="brand"><span className="brand-symbol" aria-hidden="true"><i /><i /><i /></span><span>MARKETING<br />ENGINE</span></div>
        <div>
          <span className="eyebrow">Verified workspace access</span>
          <h1 id="login-title">Growth, reconciled.<br />Access, controlled.</h1>
          <p>Measure warehouse revenue, operating cost and owner-level returns without giving creative or campaign agents unrestricted write access.</p>
        </div>
        <button className="action-button" onClick={() => { window.location.href = keycloakMode ? "/login" : getOAuthUrl(); }}>
          {keycloakMode ? "Continue with workspace SSO" : "Sign in with Kimi"}<ArrowUpRight className="size-4" />
        </button>
        <small>{keycloakMode ? "Keycloak OIDC is verified at APISIX and again by the application." : "Authentication uses your Kimi account. The public demo remains read-only."}</small>
      </section>
    </main>
  );
}
