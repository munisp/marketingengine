import { useEffect, useState } from "react";
import { tabLabel } from "@/lib/plain-copy";
import { Copy, KeyRound, Plus, Trash2, UserPlus } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import {
  ActionButton,
  EmptyState,
  Field,
  LoadingState,
  Modal,
  Notice,
  PageTitle,
  Panel,
  StatusBadge,
  Localized,
} from "@/components/product/ui";
import { dateLabel, money, titleCase } from "@/lib/format";
import { LifecycleSettings } from "@/components/product/lifecycle-settings";

type Tab = "general" | "team" | "tokens" | "lifecycle" | "audit";
const currencies = ["NGN", "USD", "EUR", "GBP", "GHS", "KES", "ZAR"] as const;

export default function Settings() {
  const { workspaceId, workspace, isAdmin, selectWorkspace } = useWorkspace();
  const utils = trpc.useUtils();
  const [tab, setTab] = useState<Tab>("general");
  const [name, setName] = useState("");
  const [brandUrl, setBrandUrl] = useState("");
  const [attributionModel, setAttributionModel] = useState<
    "last_click" | "first_click" | "linear"
  >("last_click");
  const [monthlySpendCap, setMonthlySpendCap] = useState("10000");
  const [currency, setCurrency] = useState<(typeof currencies)[number]>("NGN");
  const [message, setMessage] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "marketer" | "analyst" | "viewer">(
    "marketer"
  );
  const [tokenName, setTokenName] = useState("Warehouse ingestion");
  const [scopes, setScopes] = useState<
    Array<"metrics:write" | "costs:write" | "analytics:read">
  >(["metrics:write"]);
  const [newToken, setNewToken] = useState("");
  const [invitationLink, setInvitationLink] = useState("");
  // An invitation link opens /settings?invite=<token>: go straight to the team tab with the token filled in.
  const [acceptToken, setAcceptToken] = useState(() =>
    typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("invite") ?? ""
  );
  useEffect(() => {
    if (!acceptToken || typeof window === "undefined" || !new URLSearchParams(window.location.search).has("invite")) return;
    setTab("team");
    setMessage("You have been invited to a workspace. Check the details and click Accept invitation.");
  }, []);
  const members = trpc.workspace.members.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null }
  );
  const audit = trpc.workspace.audit.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null }
  );
  const tokens = trpc.token.list.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: isAdmin && workspaceId !== null, retry: false }
  );
  const invitations = trpc.workspace.invitations.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: isAdmin && workspaceId !== null, retry: false }
  );
  useEffect(() => {
    if (!workspace) return;
    setName(workspace.name);
    setBrandUrl(workspace.brandUrl ?? "");
    setAttributionModel(workspace.attributionModel);
    setMonthlySpendCap(workspace.monthlySpendCap);
    if ((currencies as readonly string[]).includes(workspace.currency)) setCurrency(workspace.currency as (typeof currencies)[number]);
  }, [workspace]);
  const update = trpc.workspace.updateSettings.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.workspace.get.invalidate(),
        utils.workspace.bootstrap.invalidate(),
        utils.workspace.audit.invalidate(),
      ]);
      setMessage("Workspace measurement and spend-cap settings saved.");
    },
  });
  const createWorkspace = trpc.workspace.create.useMutation({
    onSuccess: async result => {
      await utils.workspace.bootstrap.invalidate();
      selectWorkspace(result.id);
      setCreateOpen(false);
      setNewWorkspaceName("");
      setMessage(
        "Empty workspace created. Add members, campaigns and facts to begin."
      );
    },
  });
  const invite = trpc.workspace.invite.useMutation({
    onSuccess: async result => {
      await Promise.all([
        utils.workspace.invitations.invalidate(),
        utils.workspace.audit.invalidate(),
      ]);
      setInvitationLink(result.acceptUrl);
      setEmail("");
      setMessage(result.message);
    },
  });
  const acceptInvitation = trpc.workspace.acceptInvitation.useMutation({
    onSuccess: async result => {
      setAcceptToken("");
      if (typeof window !== "undefined" && window.location.search.includes("invite=")) window.history.replaceState(null, "", "/settings");
      await utils.workspace.bootstrap.invalidate();
      selectWorkspace(result.workspaceId);
      setMessage(result.message);
    },
  });
  const membershipMutation = {
    onSuccess: async (result: { message?: string }) => {
      await Promise.all([
        utils.workspace.members.invalidate(),
        utils.workspace.invitations.invalidate(),
        utils.workspace.audit.invalidate(),
        utils.workspace.bootstrap.invalidate(),
      ]);
      setMessage(result.message ?? "Team access updated.");
    },
  };
  const cancelInvitation =
    trpc.workspace.cancelInvitation.useMutation(membershipMutation);
  const suspendMember =
    trpc.workspace.setMemberSuspended.useMutation(membershipMutation);
  const removeMember =
    trpc.workspace.removeMember.useMutation(membershipMutation);
  const createToken = trpc.token.create.useMutation({
    onSuccess: async result => {
      await utils.token.list.invalidate();
      setNewToken(result.token);
      setMessage(
        "Token created. Its raw value is shown only once; only the SHA-256 hash is stored."
      );
    },
  });
  const revoke = trpc.token.revoke.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.token.list.invalidate(),
        utils.workspace.audit.invalidate(),
      ]);
      setMessage(
        "Token revoked. Subsequent API requests using it are rejected."
      );
    },
  });
  const teamError =
    invite.error ??
    acceptInvitation.error ??
    cancelInvitation.error ??
    suspendMember.error ??
    removeMember.error;
  if (!workspace) return <LoadingState />;
  return (
    <div className="page-stack">
      <PageTitle
        eyebrow="Tenant administration"
        title="Workspace control plane."
        description="Identity, membership, attribution, spend limits, API credentials and audit history remain scoped to this workspace."
        actions={
          <ActionButton onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            New workspace
          </ActionButton>
        }
      />
      {message ? (
        <Notice tone="success" title="Settings updated">
          {message}
        </Notice>
      ) : null}
      {update.error ||
      createWorkspace.error ||
      teamError ||
      createToken.error ||
      revoke.error ? (
        <Notice tone="error" title="Settings operation failed">
          {
            (
              update.error ??
              createWorkspace.error ??
              teamError ??
              createToken.error ??
              revoke.error
            )?.message
          }
        </Notice>
      ) : null}
      <div className="tab-list" role="tablist" aria-label="Settings views">
        {(["general", "team", "tokens", "lifecycle", "audit"] as Tab[]).map(value => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? "tab-active" : ""}
            onClick={() => setTab(value)}
          >
            <Localized text={tabLabel(value, titleCase)} />
          </button>
        ))}
      </div>
      {tab === "general" ? (
        <div className="data-two-column">
          <Panel>
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Measurement configuration</span>
                <h2>{workspace.name}</h2>
              </div>
            </div>
            <form
              className="form-stack"
              onSubmit={event => {
                event.preventDefault();
                if (workspaceId)
                  update.mutate({
                    workspaceId,
                    name,
                    brandUrl,
                    attributionModel,
                    monthlySpendCap: Number(monthlySpendCap),
                    currency,
                  });
              }}
            >
              <Field label="Workspace name">
                <input
                  required
                  minLength={2}
                  value={name}
                  onChange={event => setName(event.target.value)}
                  disabled={!isAdmin}
                />
              </Field>
              <Field label="Brand URL">
                <input
                  type="url"
                  value={brandUrl}
                  onChange={event => setBrandUrl(event.target.value)}
                  placeholder="https://example.com"
                  disabled={!isAdmin}
                />
              </Field>
              <div className="form-two">
                <Field
                  label="Default attribution"
                  hint="New aggregate ingestion uses this model."
                >
                  <select
                    value={attributionModel}
                    onChange={event =>
                      setAttributionModel(
                        event.target.value as typeof attributionModel
                      )
                    }
                    disabled={!isAdmin}
                  >
                    <option value="last_click">Last click</option>
                    <option value="first_click">First click</option>
                    <option value="linear">Linear</option>
                  </select>
                </Field>
                <Field label="Reporting currency" hint="Money on every page is shown in this currency.">
                  <select
                    value={currency}
                    onChange={event => setCurrency(event.target.value as typeof currency)}
                    disabled={!isAdmin}
                  >
                    {currencies.map(code => <option key={code} value={code}>{code}</option>)}
                  </select>
                </Field>
                <Field label="Monthly spend cap">
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={monthlySpendCap}
                    onChange={event => setMonthlySpendCap(event.target.value)}
                    disabled={!isAdmin}
                  />
                </Field>
              </div>
              <ActionButton
                type="submit"
                disabled={!isAdmin}
                loading={update.isPending}
              >
                Save settings
              </ActionButton>
            </form>
          </Panel>
          <Panel className="definition-panel">
            <span className="eyebrow">Workspace details</span>
            <h2>{workspace.slug}</h2>
            <dl>
              <div>
                <dt>Your role</dt>
                <dd>{titleCase(workspace.role)}</dd>
              </div>
              <div>
                <dt>Currency</dt>
                <dd>{workspace.currency}</dd>
              </div>
              <div>
                <dt>Spend cap</dt>
                <dd>
                  {money(Number(workspace.monthlySpendCap), workspace.currency)}{" "}
                  / month
                </dd>
              </div>
              <div>
                <dt>Deployment identity</dt>
                <dd>
                  Email sign-in (Keycloak)
                </dd>
              </div>
              <div>
                <dt>Control plane</dt>
                <dd>Private database, with each workspace kept separate</dd>
              </div>
            </dl>
            {!isAdmin ? (
              <Notice title="Administrator access required">
                Only workspace owners and admins can change these settings.
              </Notice>
            ) : null}
          </Panel>
        </div>
      ) : null}
      {tab === "team" ? (
        <>
          <div className="data-two-column">
            <Panel>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Membership</span>
                  <h2>Invite a team member</h2>
                </div>
                <UserPlus className="size-5 text-[var(--cyan)]" />
              </div>
              <form
                className="form-stack"
                onSubmit={event => {
                  event.preventDefault();
                  if (workspaceId) invite.mutate({ workspaceId, email, role });
                }}
              >
                <Field
                  label="Email address"
                  hint="Your colleague signs in or creates an account with this exact email, then opens the invitation link."
                >
                  <input
                    required
                    type="email"
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                  />
                </Field>
                <Field label="Workspace role">
                  <select
                    value={role}
                    onChange={event =>
                      setRole(event.target.value as typeof role)
                    }
                  >
                    <option value="admin">Admin · settings and review</option>
                    <option value="marketer">Marketer · write workflows</option>
                    <option value="analyst">Analyst · read only</option>
                    <option value="viewer">Viewer · read only</option>
                  </select>
                </Field>
                <ActionButton
                  type="submit"
                  disabled={!isAdmin}
                  loading={invite.isPending}
                >
                  <UserPlus className="size-4" />
                  Create invitation
                </ActionButton>
              </form>
              {invitationLink ? (
                <Notice
                  tone="success"
                  title="Invitation link (works once, for 7 days)"
                >
                  <code className="break-url">{invitationLink}</code>
                  <ActionButton
                    variant="secondary"
                    onClick={async () => {
                      await navigator.clipboard.writeText(invitationLink);
                      setMessage("Invitation link copied. Send it to your colleague.");
                    }}
                  >
                    <Copy className="size-4" />
                    Copy link
                  </ActionButton>
                </Notice>
              ) : null}
            </Panel>
            <Panel className="definition-panel">
              <span className="eyebrow">Role boundaries</span>
              <h2>Least privilege by default.</h2>
              <dl>
                <div>
                  <dt>Owner / admin</dt>
                  <dd>Settings, tokens and second-person approval</dd>
                </div>
                <div>
                  <dt>Marketer</dt>
                  <dd>Campaign, creative, ingestion and proposal writes</dd>
                </div>
                <div>
                  <dt>Analyst / viewer</dt>
                  <dd>Read-only measurement and provenance</dd>
                </div>
                <div>
                  <dt>Public demo</dt>
                  <dd>Read-only regardless of authentication state</dd>
                </div>
              </dl>
              <form
                className="form-stack"
                onSubmit={event => {
                  event.preventDefault();
                  acceptInvitation.mutate({ token: acceptToken });
                }}
              >
                <Field
                  label="Accept an invitation"
                  hint="Opening the invitation link fills this in. It must be for the email you signed in with, and lasts seven days."
                >
                  <input
                    value={acceptToken}
                    onChange={event => setAcceptToken(event.target.value)}
                    minLength={32}
                    required
                    placeholder="Invitation code from the link"
                  />
                </Field>
                <ActionButton
                  type="submit"
                  variant="secondary"
                  loading={acceptInvitation.isPending}
                >
                  Accept invitation
                </ActionButton>
              </form>
            </Panel>
          </div>
          <Panel>
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Workspace people</span>
                <h2>{members.data?.length ?? 0} members</h2>
              </div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Joined</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {members.data?.map(member => (
                    <tr key={member.id}>
                      <td>
                        <strong>{member.name ?? "Unnamed user"}</strong>
                      </td>
                      <td>{member.email}</td>
                      <td>
                        <StatusBadge value={member.role} />
                      </td>
                      <td>
                        <StatusBadge
                          value={member.suspendedAt ? "blocked" : "active"}
                        />
                      </td>
                      <td>{dateLabel(member.joinedAt)}</td>
                      <td>
                        {isAdmin && member.role !== "owner" ? (
                          <div className="button-row">
                            <ActionButton
                              variant="ghost"
                              onClick={() =>
                                suspendMember.mutate({
                                  workspaceId: workspaceId!,
                                  memberUserId: member.id,
                                  suspended: !member.suspendedAt,
                                })
                              }
                            >
                              {member.suspendedAt ? "Restore" : "Suspend"}
                            </ActionButton>
                            <ActionButton
                              variant="danger"
                              onClick={() =>
                                removeMember.mutate({
                                  workspaceId: workspaceId!,
                                  memberUserId: member.id,
                                })
                              }
                            >
                              Remove
                            </ActionButton>
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          {isAdmin ? (
            <Panel>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Invitation lifecycle</span>
                  <h2>
                    {invitations.data?.filter(
                      item =>
                        !item.acceptedAt &&
                        !item.cancelledAt &&
                        item.expiresAt > new Date()
                    ).length ?? 0}{" "}
                    pending
                  </h2>
                </div>
              </div>
              {invitations.data?.length ? (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Email</th>
                        <th>Role</th>
                        <th>Expires</th>
                        <th>Status</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {invitations.data.map(item => {
                        const status = item.acceptedAt
                          ? "accepted"
                          : item.cancelledAt
                            ? "cancelled"
                            : item.expiresAt <= new Date()
                              ? "expired"
                              : "pending";
                        return (
                          <tr key={item.id}>
                            <td>{item.email}</td>
                            <td>{item.role}</td>
                            <td>{dateLabel(item.expiresAt)}</td>
                            <td>
                              <StatusBadge value={status} />
                            </td>
                            <td>
                              {status === "pending" ? (
                                <ActionButton
                                  variant="ghost"
                                  onClick={() =>
                                    cancelInvitation.mutate({
                                      workspaceId: workspaceId!,
                                      invitationId: item.id,
                                    })
                                  }
                                >
                                  Cancel
                                </ActionButton>
                              ) : (
                                "—"
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  title="No invitations"
                  description="Create a one-time, expiring invitation to grant workspace access without requiring a prior sign-in."
                />
              )}
            </Panel>
          ) : null}
        </>
      ) : null}
      {tab === "tokens" ? (
        <>
          {isAdmin ? (
            <>
              <div className="data-two-column">
                <Panel>
                  <div className="panel-heading">
                    <div>
                      <span className="eyebrow">Scoped API credentials</span>
                      <h2>Mint an ingestion token</h2>
                    </div>
                    <KeyRound className="size-5 text-[var(--cyan)]" />
                  </div>
                  <form
                    className="form-stack"
                    onSubmit={event => {
                      event.preventDefault();
                      if (workspaceId)
                        createToken.mutate({
                          workspaceId,
                          name: tokenName,
                          scopes,
                          expiresInDays: 90,
                        });
                    }}
                  >
                    <Field label="Token name">
                      <input
                        required
                        minLength={2}
                        value={tokenName}
                        onChange={event => setTokenName(event.target.value)}
                      />
                    </Field>
                    <Field label="Scopes">
                      <div className="checkbox-stack">
                        {(
                          [
                            "metrics:write",
                            "costs:write",
                            "analytics:read",
                          ] as const
                        ).map(scope => (
                          <label key={scope}>
                            <input
                              type="checkbox"
                              checked={scopes.includes(scope)}
                              onChange={event =>
                                setScopes(
                                  event.target.checked
                                    ? [...scopes, scope]
                                    : scopes.filter(item => item !== scope)
                                )
                              }
                            />
                            {scope}
                          </label>
                        ))}
                      </div>
                    </Field>
                    <ActionButton
                      type="submit"
                      loading={createToken.isPending}
                      disabled={scopes.length === 0}
                    >
                      Create API key
                    </ActionButton>
                  </form>
                  {newToken ? (
                    <div className="token-reveal">
                      <code>{newToken}</code>
                      <ActionButton
                        variant="secondary"
                        onClick={async () => {
                          await navigator.clipboard.writeText(newToken);
                          setMessage(
                            "Raw token copied. Store it in your secret manager."
                          );
                        }}
                      >
                        <Copy className="size-4" />
                        Copy once
                      </ActionButton>
                    </div>
                  ) : null}
                </Panel>
                <Panel className="definition-panel">
                  <span className="eyebrow">Token-authenticated endpoints</span>
                  <h2>Push facts. Read structures.</h2>
                  <pre className="api-example">
                    POST /api/ingest/metrics{`\n`}POST /api/ingest/costs{`\n`}
                    POST /api/ingest/mcp{`\n\n`}Authorization: Bearer YOUR_TOKEN
                  </pre>
                  <p>
                    Metric and cost tokens cannot read analytics. Analytics
                    tokens cannot write facts. Tokens expire after 90 days and
                    can be revoked immediately.
                  </p>
                </Panel>
              </div>
              <Panel>
                <div className="panel-heading">
                  <div>
                    <span className="eyebrow">Credential registry</span>
                    <h2>Hashes, prefixes and revocation</h2>
                  </div>
                </div>
                {tokens.data?.length ? (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Prefix</th>
                          <th>Scopes</th>
                          <th>Expires</th>
                          <th>Last used</th>
                          <th>Status</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {tokens.data.map(token => (
                          <tr key={token.id}>
                            <td>
                              <strong>{token.name}</strong>
                            </td>
                            <td>
                              <code>{token.prefix}…</code>
                            </td>
                            <td>{token.scopes.join(", ")}</td>
                            <td>{dateLabel(token.expiresAt)}</td>
                            <td>{dateLabel(token.lastUsedAt)}</td>
                            <td>
                              <StatusBadge
                                value={token.revokedAt ? "rejected" : "active"}
                              />
                            </td>
                            <td>
                              <ActionButton
                                variant="ghost"
                                disabled={!!token.revokedAt}
                                onClick={() =>
                                  workspaceId &&
                                  revoke.mutate({
                                    workspaceId,
                                    tokenId: token.id,
                                  })
                                }
                              >
                                <Trash2 className="size-4" />
                                Revoke
                              </ActionButton>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    title="No API tokens"
                    description="Create a scoped token for the ingestion API or structured MCP methods."
                  />
                )}
              </Panel>
            </>
          ) : (
            <Notice title="Owner or admin access required">
              API keys are hidden from viewers, analysts, marketers and the public demo.
            </Notice>
          )}
        </>
      ) : null}
      {tab === "lifecycle" && workspaceId ? <LifecycleSettings key={workspaceId} workspaceId={workspaceId} /> : null}
      {tab === "audit" ? (
        <Panel>
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Activity log</span>
              <h2>Recent control-plane events</h2>
            </div>
          </div>
          {audit.data?.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Entity</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.data.map(({ log, actorName }) => (
                    <tr key={log.id}>
                      <td>{dateLabel(log.createdAt)}</td>
                      <td>{actorName ?? "System / ingestion"}</td>
                      <td>
                        <code>{log.action}</code>
                      </td>
                      <td>
                        {log.entityType} #{log.entityId}
                      </td>
                      <td>
                        <details>
                          <summary>Inspect</summary>
                          <pre>{JSON.stringify(log.metadata, null, 2)}</pre>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title="No audit events"
              description="Workspace mutations and ingestion runs append audit records here."
            />
          )}
        </Panel>
      ) : null}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create an empty workspace"
        description="A separate tenant with its own members, campaigns, facts, tokens and audit history."
      >
        <form
          className="form-stack"
          onSubmit={event => {
            event.preventDefault();
            createWorkspace.mutate({ name: newWorkspaceName, brandUrl: "" });
          }}
        >
          <Field label="Workspace name">
            <input
              required
              minLength={2}
              maxLength={160}
              value={newWorkspaceName}
              onChange={event => setNewWorkspaceName(event.target.value)}
            />
          </Field>
          <div className="modal-actions">
            <ActionButton
              type="button"
              variant="ghost"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </ActionButton>
            <ActionButton type="submit" loading={createWorkspace.isPending}>
              Create workspace
            </ActionButton>
          </div>
        </form>
      </Modal>
    </div>
  );
}
