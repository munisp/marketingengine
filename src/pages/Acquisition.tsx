import { useMemo, useState, type FormEvent } from "react";
import {
  Clipboard,
  FilePlus2,
  Link2,
  RefreshCw,
  Send,
  UserCheck,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useWorkspace } from "@/components/product/workspace-provider";
import {
  ActionButton,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  Notice,
  PageTitle,
  Panel,
  StatusBadge,
} from "@/components/product/ui";
import { dateLabel } from "@/lib/format";
import { ConciergeLeadStatus, ConciergeLinkPanel } from "@/components/product/concierge-link-panel";

type Stage = "new" | "contacted" | "qualified" | "appointment" | "won" | "lost";

export default function Acquisition() {
  const { workspaceId, canWrite, user } = useWorkspace();
  const utils = trpc.useUtils();
  const [message, setMessage] = useState("");
  const [formName, setFormName] = useState("Website enquiry form");
  const [origins, setOrigins] = useState(() => window.location.origin);
  const [formProfileId, setFormProfileId] = useState("");
  const [slaMinutes, setSlaMinutes] = useState(60);
  const [formToken, setFormToken] = useState("");
  const [selectedLeadId, setSelectedLeadId] = useState<number | null>(null);
  const [assignedTo, setAssignedTo] = useState("");
  const [stage, setStage] = useState<Stage>("contacted");
  const [stageNote, setStageNote] = useState(
    "Reviewed the customer request and recorded the next step."
  );
  const [lostReason, setLostReason] = useState("");
  const [activityKind, setActivityKind] = useState<
    "note" | "call" | "email" | "task" | "appointment"
  >("note");
  const [activityBody, setActivityBody] = useState("");
  const [activityDue, setActivityDue] = useState("");
  const [recycleFollowUp, setRecycleFollowUp] = useState("");
  const [recycleNote, setRecycleNote] = useState(
    "Requalify the enquiry and confirm whether the customer's needs or timing have changed."
  );
  const [hubSpotConnectionId, setHubSpotConnectionId] = useState("");
  const [privacyReviewConfirmed, setPrivacyReviewConfirmed] = useState(false);
  const [revenueProfileId, setRevenueProfileId] = useState("");
  const [deploymentProfileId, setDeploymentProfileId] = useState("");
  const [platform, setPlatform] = useState<"meta_ads" | "google_ads">(
    "meta_ads"
  );
  const [connectionId, setConnectionId] = useState("");
  const [creativeId, setCreativeId] = useState("");
  const [facebookPageId, setFacebookPageId] = useState("");
  const [accountCurrency, setAccountCurrency] = useState("NGN");
  const overview = trpc.acquisition.overview.useQuery(
    { workspaceId: workspaceId ?? 0 },
    { enabled: workspaceId !== null, retry: false }
  );
  const invalidate = async () => {
    await utils.acquisition.overview.invalidate();
  };
  const onError = (error: { message: string }) => setMessage(error.message);
  const createForm = trpc.acquisition.createForm.useMutation({
    onSuccess: async result => {
      setFormToken(result.token);
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const toggleForm = trpc.acquisition.toggleForm.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const requestDeployment = trpc.acquisition.requestDeployment.useMutation({
    onSuccess: async () => {
      setMessage(
        "Deployment is waiting for a second-person review. No provider request has been made."
      );
      await invalidate();
    },
    onError,
  });
  const approveDeployment = trpc.acquisition.approveDeployment.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const verifyDeployment = trpc.acquisition.verifyDeployment.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const cancelDeployment = trpc.acquisition.cancelDeployment.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const assignLead = trpc.acquisition.assignLead.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const changeStage = trpc.acquisition.changeLeadStage.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const recycleLead = trpc.acquisition.recycleLead.useMutation({
    onSuccess: async result => {
      setRecycleFollowUp("");
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const syncHubSpot = trpc.acquisition.syncLeadToHubSpot.useMutation({
    onSuccess: async result => {
      setPrivacyReviewConfirmed(false);
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const addActivity = trpc.acquisition.addActivity.useMutation({
    onSuccess: async result => {
      setActivityBody("");
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const completeActivity = trpc.acquisition.completeActivity.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const linkRevenue = trpc.acquisition.linkRevenueEnquiry.useMutation({
    onSuccess: async result => {
      setMessage(result.message);
      await invalidate();
    },
    onError,
  });
  const selectedLead =
    overview.data?.leads.find(lead => lead.id === selectedLeadId) ??
    overview.data?.leads[0] ??
    null;
  const selectedActivities = useMemo(
    () =>
      overview.data?.activities.filter(
        activity => activity.leadId === selectedLead?.id
      ) ?? [],
    [overview.data, selectedLead?.id]
  );
  const provider = platform === "meta_ads" ? "meta" : "google_ads";
  const providerConnections =
    overview.data?.connections.filter(item =>
      item.provider === provider && item.status === "connected" && item.access === "write"
    ) ?? [];
  const deploymentPlans =
    overview.data?.profiles.filter(profile => profile.growthPlans[platform]) ??
    [];
  const selectedDeploymentPlan = overview.data?.profiles.find(
    profile => profile.id === Number(deploymentProfileId)
  )?.growthPlans[platform];
  const eligibleCreatives = overview.data?.approvedCreatives.filter(creative => {
    if (!selectedDeploymentPlan) return false;
    return platform === "meta_ads"
      ? creative.format === "static" && selectedDeploymentPlan.objective === "website_visits"
      : creative.format === "landing_page" && selectedDeploymentPlan.objective !== "awareness";
  }) ?? [];
  const hubSpotConnections =
    overview.data?.connections.filter(item => item.provider === "hubspot") ??
    [];
  const selectedProviderLinks =
    overview.data?.providerLinks.filter(
      link => link.leadId === selectedLead?.id
    ) ?? [];

  const submitForm = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    createForm.mutate({
      workspaceId,
      name: formName,
      marketProfileId: formProfileId ? Number(formProfileId) : undefined,
      allowedOrigins: origins.split(/[\s,]+/).filter(Boolean),
      responseSlaMinutes: slaMinutes,
    });
  };
  const submitDeployment = (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    requestDeployment.mutate({
      workspaceId,
      marketProfileId: Number(deploymentProfileId),
      platform,
      connectionId: Number(connectionId),
      creativeId: Number(creativeId),
      facebookPageId: platform === "meta_ads" ? facebookPageId : undefined,
      accountCurrency,
      idempotencyKey: crypto.randomUUID(),
    });
  };

  return (
    <div className="page-stack">
      <PageTitle
        eyebrow="Acquisition to enquiry"
        title="Lead capture & campaign deployment"
        description="Consent-aware source evidence, durable public enquiries, response operations, and independently reviewed paused campaign/creative/ad deployment. Enquiries are not sales; provider acceptance is not delivery."
      />
      {!canWrite ? (
        <Notice title="Read-only acquisition view">
          Sign in with an operator role to capture configuration, assignments,
          activities, and campaign approvals.
        </Notice>
      ) : null}
      {message ? <Notice title="Workflow result">{message}</Notice> : null}
      {overview.isLoading ? (
        <LoadingState label="Loading acquisition and CRM evidence…" />
      ) : null}
      {overview.error ? <ErrorState error={overview.error} /> : null}
      {overview.data ? (
        <>
          <div className="seo-metric-strip">
            <div>
              <span>New leads</span>
              <strong>{overview.data.summary.newLeads}</strong>
            </div>
            <div>
              <span>Response SLA overdue</span>
              <strong>{overview.data.summary.overdue}</strong>
            </div>
            <div>
              <span>Qualified / appointments</span>
              <strong>{overview.data.summary.qualified}</strong>
            </div>
            <div>
              <span>Won · not necessarily collected</span>
              <strong>{overview.data.summary.won}</strong>
            </div>
          </div>
          <div className="seo-two-column">
            <Panel>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Public capture</span>
                  <h2>Create an enquiry form</h2>
                </div>
                <FilePlus2 className="size-5 text-[var(--cyan)]" />
              </div>
              <form className="form-stack" onSubmit={submitForm}>
                <Field label="Form name">
                  <input
                    value={formName}
                    onChange={event => setFormName(event.target.value)}
                    required
                    disabled={!canWrite}
                  />
                </Field>
                <Field label="Market profile (optional)">
                  <select
                    value={formProfileId}
                    onChange={event => setFormProfileId(event.target.value)}
                    disabled={!canWrite}
                  >
                    <option value="">General workspace enquiry</option>
                    {overview.data.profiles.map(profile => (
                      <option key={profile.id} value={profile.id}>
                        {profile.businessName} · {profile.domainId}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label="Allowed origins"
                  hint="Comma-separated exact HTTPS origins. Localhost HTTP is allowed only for development."
                >
                  <textarea
                    value={origins}
                    onChange={event => setOrigins(event.target.value)}
                    required
                    disabled={!canWrite}
                  />
                </Field>
                <Field label="Response SLA minutes">
                  <input
                    type="number"
                    min={5}
                    max={10080}
                    value={slaMinutes}
                    onChange={event =>
                      setSlaMinutes(Number(event.target.value))
                    }
                    disabled={!canWrite}
                  />
                </Field>
                <ActionButton
                  type="submit"
                  loading={createForm.isPending}
                  disabled={!canWrite}
                >
                  Create website form link
                </ActionButton>
              </form>
              {formToken ? (
                <Notice tone="success" title="Copy the form key now (shown once)">
                  <code className="break-url">{formToken}</code>
                  <ActionButton
                    variant="secondary"
                    onClick={async () => {
                      await navigator.clipboard.writeText(formToken);
                      setMessage(
                        "Form key copied. It disappears when you refresh this page and can't be shown again."
                      );
                    }}
                  >
                    <Clipboard className="size-4" />
                    Copy form key
                  </ActionButton>
                </Notice>
              ) : null}
            </Panel>
            <Panel>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Guided advertising</span>
                  <h2>Request paused campaign creation</h2>
                </div>
              </div>
              <form className="form-stack" onSubmit={submitDeployment}>
                <Field label="Saved draft plan">
                  <select
                    value={deploymentProfileId}
                    onChange={event => {
                      setDeploymentProfileId(event.target.value);
                      setCreativeId("");
                      const profile = overview.data.profiles.find(
                        item => item.id === Number(event.target.value)
                      );
                      if (profile) setAccountCurrency(profile.currency);
                    }}
                    required
                    disabled={!canWrite}
                  >
                    <option value="">
                      Choose a profile with a {platform} draft
                    </option>
                    {deploymentPlans.map(profile => (
                      <option key={profile.id} value={profile.id}>
                        {profile.businessName}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Platform">
                  <select
                    value={platform}
                    onChange={event => {
                      setPlatform(
                        event.target.value as "meta_ads" | "google_ads"
                      );
                      setDeploymentProfileId("");
                      setConnectionId("");
                      setCreativeId("");
                    }}
                    disabled={!canWrite}
                  >
                    <option value="meta_ads">Meta Ads</option>
                    <option value="google_ads">Google Ads</option>
                  </select>
                </Field>
                <Field label="Tested provider connection">
                  <select
                    value={connectionId}
                    onChange={event => setConnectionId(event.target.value)}
                    required
                    disabled={!canWrite}
                  >
                    <option value="">Choose connection</option>
                    {providerConnections.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.accountName} · {item.status}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field
                  label="Independently approved creative"
                  hint={platform === "meta_ads"
                    ? "Meta supports website-traffic drafts with a rights-cleared static JPEG, PNG, or WebP. The selected market country is the only targeting applied."
                    : "Google supports non-awareness Search drafts with rights-cleared landing-page copy. Three distinct headlines (maximum 30 characters) and two descriptions (maximum 90) are required. No keywords or bids are created."}
                >
                  <select
                    value={creativeId}
                    onChange={event => setCreativeId(event.target.value)}
                    required
                    disabled={!canWrite || !deploymentProfileId}
                  >
                    <option value="">Choose approved creative</option>
                    {eligibleCreatives.map(creative => (
                      <option key={creative.id} value={creative.id}>
                        {creative.title} · {creative.format} · independently reviewed
                      </option>
                    ))}
                  </select>
                </Field>
                {platform === "meta_ads" ? (
                  <Field
                    label="Facebook Page ID for the ad identity"
                    hint="Use the numeric Page ID, not a profile, business, ad-account, or campaign ID. It is saved as execution evidence, not as a credential."
                  >
                    <input
                      value={facebookPageId}
                      onChange={event => setFacebookPageId(event.target.value.replace(/\D/g, ""))}
                      pattern="[0-9]{3,30}"
                      inputMode="numeric"
                      required
                      disabled={!canWrite}
                      placeholder="Numeric Facebook Page ID"
                    />
                  </Field>
                ) : null}
                <Field
                  label="Confirmed account currency"
                  hint="Must match the draft. The complete chain remains paused; no currency conversion or live activation is performed."
                >
                  <input
                    value={accountCurrency}
                    pattern="[A-Z]{3}"
                    maxLength={3}
                    required
                    disabled={!canWrite}
                    onChange={event =>
                      setAccountCurrency(event.target.value.toUpperCase())
                    }
                  />
                </Field>
                <ActionButton
                  type="submit"
                  disabled={!canWrite || !deploymentProfileId || !connectionId || !creativeId || (platform === "meta_ads" && !facebookPageId)}
                  loading={requestDeployment.isPending}
                >
                  Send for approval
                </ActionButton>
              </form>
            </Panel>
          </div>
          <Panel>
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Form endpoints</span>
                <h2>Capture configuration</h2>
              </div>
            </div>
            {overview.data.forms.length === 0 ? (
              <EmptyState
                title="No public forms"
                description="Create a form to obtain a single-purpose public token and begin accepting enquiries."
              />
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Form</th>
                      <th>Origins</th>
                      <th>SLA</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.data.forms.map(form => (
                      <tr key={form.id}>
                        <td>
                          <strong>{form.name}</strong>
                          <small>Created {dateLabel(form.createdAt)}</small>
                        </td>
                        <td>{form.allowedOrigins.join(", ")}</td>
                        <td>{form.responseSlaMinutes} minutes</td>
                        <td>
                          <StatusBadge
                            value={form.active ? "active" : "paused"}
                          />
                        </td>
                        <td>
                          <ActionButton
                            variant="secondary"
                            disabled={!canWrite}
                            onClick={() =>
                              toggleForm.mutate({
                                workspaceId: workspaceId!,
                                formId: form.id,
                                active: !form.active,
                              })
                            }
                          >
                            {form.active ? "Disable" : "Enable"}
                          </ActionButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          <ConciergeLinkPanel />
          <div className="seo-two-column">
            <Panel>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Response queue</span>
                  <h2>Leads and pipeline</h2>
                </div>
                <UserCheck className="size-5 text-[var(--cyan)]" />
              </div>
              {overview.data.leads.length === 0 ? (
                <EmptyState
                  title="No captured leads"
                  description="Public submissions will appear here with consent and source evidence."
                />
              ) : (
                <div className="evidence-list">
                  {overview.data.leads.map(lead => (
                    <button
                      type="button"
                      className="evidence-row text-left"
                      key={lead.id}
                      onClick={() => setSelectedLeadId(lead.id)}
                    >
                      <div className="issue-label">
                        <strong>{lead.customerName}</strong>
                        <StatusBadge value={lead.stage} />
                        {!lead.respondedAt &&
                        lead.responseSlaDueAt < new Date() ? (
                          <StatusBadge value="failed" />
                        ) : null}
                      </div>
                      <span>
                        {lead.email ?? lead.phoneE164} · {lead.sourceChannel} ·{" "}
                        {dateLabel(lead.createdAt)}
                      </span>
                      <small>
                        {lead.leadReference}
                        {lead.revenueEnquiryId
                          ? ` · Enquiry #${lead.revenueEnquiryId}`
                          : ""}
                      </small>
                      <ConciergeLeadStatus lead={lead} />
                    </button>
                  ))}
                </div>
              )}
            </Panel>
            <Panel>
              <div className="panel-heading">
                <div>
                  <span className="eyebrow">Lead inspector</span>
                  <h2>{selectedLead?.customerName ?? "Select a lead"}</h2>
                </div>
              </div>
              {selectedLead ? (
                <div className="advanced-seo-stack">
                  <p>{selectedLead.message || "No customer note supplied."}</p>
                  <ConciergeLeadStatus lead={selectedLead} withAction />
                  <div className="evidence-meta">
                    <span>Consent: {selectedLead.consentBasis}</span>
                    <span>
                      SLA due: {dateLabel(selectedLead.responseSlaDueAt)}
                    </span>
                    <span>
                      Responded:{" "}
                      {selectedLead.respondedAt
                        ? dateLabel(selectedLead.respondedAt)
                        : "not yet"}
                    </span>
                    <span>
                      Next follow-up:{" "}
                      {selectedLead.nextFollowUpAt
                        ? dateLabel(selectedLead.nextFollowUpAt)
                        : "not scheduled"}
                    </span>
                  </div>
                  <form
                    className="form-grid-2"
                    onSubmit={event => {
                      event.preventDefault();
                      assignLead.mutate({
                        workspaceId: workspaceId!,
                        leadId: selectedLead.id,
                        assignedTo: assignedTo ? Number(assignedTo) : null,
                        responseSlaMinutes: slaMinutes,
                      });
                    }}
                  >
                    <Field label="Assigned operator">
                      <select
                        value={assignedTo}
                        onChange={event => setAssignedTo(event.target.value)}
                        disabled={!canWrite}
                      >
                        <option value="">Unassigned</option>
                        {overview.data.members
                          .filter(member => member.role !== "viewer")
                          .map(member => (
                            <option key={member.userId} value={member.userId}>
                              User #{member.userId} · {member.role}
                            </option>
                          ))}
                      </select>
                    </Field>
                    <Field label="New SLA minutes">
                      <input
                        type="number"
                        min={5}
                        value={slaMinutes}
                        onChange={event =>
                          setSlaMinutes(Number(event.target.value))
                        }
                        disabled={!canWrite}
                      />
                    </Field>
                    <ActionButton type="submit" disabled={!canWrite}>
                      Save assignment
                    </ActionButton>
                  </form>
                  <form
                    className="form-stack"
                    onSubmit={event => {
                      event.preventDefault();
                      changeStage.mutate({
                        workspaceId: workspaceId!,
                        leadId: selectedLead.id,
                        stage,
                        note: stageNote,
                        lostReason: stage === "lost" ? lostReason : undefined,
                      });
                    }}
                  >
                    <div className="form-grid-2">
                      <Field label="Pipeline stage">
                        <select
                          value={stage}
                          onChange={event =>
                            setStage(event.target.value as Stage)
                          }
                          disabled={!canWrite}
                        >
                          {[
                            "new",
                            "contacted",
                            "qualified",
                            "appointment",
                            "won",
                            "lost",
                          ].map(item => (
                            <option key={item}>{item}</option>
                          ))}
                        </select>
                      </Field>
                      <Field label="Evidence note">
                        <input
                          value={stageNote}
                          onChange={event => setStageNote(event.target.value)}
                          minLength={2}
                          required
                          disabled={!canWrite}
                        />
                      </Field>
                    </div>
                    {stage === "lost" ? (
                      <Field label="Lost reason">
                        <input
                          value={lostReason}
                          onChange={event => setLostReason(event.target.value)}
                          required
                          disabled={!canWrite}
                        />
                      </Field>
                    ) : null}
                    <ActionButton type="submit" disabled={!canWrite}>
                      Record stage change
                    </ActionButton>
                  </form>
                  {selectedLead.stage === "lost" ? (
                    <form
                      className="form-stack"
                      onSubmit={event => {
                        event.preventDefault();
                        recycleLead.mutate({
                          workspaceId: workspaceId!,
                          leadId: selectedLead.id,
                          followUpAt: new Date(recycleFollowUp).toISOString(),
                          responseSlaMinutes: slaMinutes,
                          note: recycleNote,
                        });
                      }}
                    >
                      <Notice title="Recycle without erasing history">
                        The current lost reason (
                        {selectedLead.lostReason || "not recorded"}) will be
                        preserved in the activity timeline. Recycling does not
                        create revenue.
                      </Notice>
                      <Field label="Future follow-up">
                        <input
                          type="datetime-local"
                          value={recycleFollowUp}
                          onChange={event =>
                            setRecycleFollowUp(event.target.value)
                          }
                          required
                          disabled={!canWrite}
                        />
                      </Field>
                      <Field label="Requalification plan">
                        <textarea
                          value={recycleNote}
                          onChange={event => setRecycleNote(event.target.value)}
                          minLength={2}
                          required
                          disabled={!canWrite}
                        />
                      </Field>
                      <ActionButton
                        type="submit"
                        variant="secondary"
                        disabled={!canWrite}
                        loading={recycleLead.isPending}
                      >
                        <RefreshCw className="size-4" />
                        Recycle lost lead
                      </ActionButton>
                    </form>
                  ) : null}
                  <form
                    className="form-stack"
                    onSubmit={event => {
                      event.preventDefault();
                      addActivity.mutate({
                        workspaceId: workspaceId!,
                        leadId: selectedLead.id,
                        kind: activityKind,
                        body: activityBody,
                        dueAt:
                          ["task", "appointment"].includes(activityKind) &&
                          activityDue
                            ? new Date(activityDue).toISOString()
                            : undefined,
                        markResponded: ["call", "email"].includes(activityKind),
                      });
                    }}
                  >
                    <div className="form-grid-2">
                      <Field label="Activity">
                        <select
                          value={activityKind}
                          onChange={event =>
                            setActivityKind(
                              event.target.value as typeof activityKind
                            )
                          }
                          disabled={!canWrite}
                        >
                          {["note", "call", "email", "task", "appointment"].map(
                            item => (
                              <option key={item}>{item}</option>
                            )
                          )}
                        </select>
                      </Field>
                      {["task", "appointment"].includes(activityKind) ? (
                        <Field label="Due date">
                          <input
                            type="datetime-local"
                            value={activityDue}
                            onChange={event =>
                              setActivityDue(event.target.value)
                            }
                            required
                            disabled={!canWrite}
                          />
                        </Field>
                      ) : null}
                    </div>
                    <Field label="Activity evidence">
                      <textarea
                        value={activityBody}
                        onChange={event => setActivityBody(event.target.value)}
                        minLength={2}
                        maxLength={4000}
                        required
                        disabled={!canWrite}
                      />
                    </Field>
                    <ActionButton type="submit" disabled={!canWrite}>
                      Add activity
                    </ActionButton>
                  </form>
                  <form
                    className="form-stack"
                    onSubmit={event => {
                      event.preventDefault();
                      syncHubSpot.mutate({
                        workspaceId: workspaceId!,
                        leadId: selectedLead.id,
                        connectionId: Number(hubSpotConnectionId),
                        privacyReviewConfirmed: true,
                        idempotencyKey: crypto.randomUUID(),
                      });
                    }}
                  >
                    <Field
                      label="HubSpot contact upsert"
                      hint="Uses the tenant-owned token and email as the upsert key. Provider acceptance does not imply marketing permission or customer engagement."
                    >
                      <select
                        value={hubSpotConnectionId}
                        onChange={event =>
                          setHubSpotConnectionId(event.target.value)
                        }
                        required
                        disabled={!canWrite || hubSpotConnections.length === 0}
                      >
                        <option value="">
                          {hubSpotConnections.length
                            ? "Choose HubSpot connection"
                            : "Configure HubSpot in Operations first"}
                        </option>
                        {hubSpotConnections.map(item => (
                          <option key={item.id} value={item.id}>
                            {item.accountName} · {item.status}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={privacyReviewConfirmed}
                        onChange={event =>
                          setPrivacyReviewConfirmed(event.target.checked)
                        }
                        disabled={!canWrite}
                        required
                      />
                      <span>
                        I confirmed a lawful privacy basis for this CRM transfer
                        and the contact's expectations.
                      </span>
                    </label>
                    <ActionButton
                      type="submit"
                      variant="secondary"
                      disabled={
                        !canWrite ||
                        !hubSpotConnectionId ||
                        !privacyReviewConfirmed ||
                        !selectedLead.email
                      }
                      loading={syncHubSpot.isPending}
                    >
                      <Send className="size-4" />
                      Upsert contact once
                    </ActionButton>
                    {selectedProviderLinks.map(link => (
                      <small key={link.id}>
                        HubSpot ID {link.externalId} · inbound{" "}
                        {link.lastInboundAt
                          ? dateLabel(link.lastInboundAt)
                          : "none"}{" "}
                        · outbound{" "}
                        {link.lastOutboundAt
                          ? dateLabel(link.lastOutboundAt)
                          : "none"}
                      </small>
                    ))}
                  </form>
                  <div className="evidence-list">
                    {selectedActivities.map(activity => (
                      <div className="evidence-row" key={activity.id}>
                        <div className="issue-label">
                          <strong>{activity.kind}</strong>
                          <StatusBadge
                            value={
                              activity.completedAt ? "completed" : "pending"
                            }
                          />
                        </div>
                        <p>{activity.body}</p>
                        {activity.dueAt && !activity.completedAt ? (
                          <ActionButton
                            variant="ghost"
                            disabled={!canWrite}
                            onClick={() =>
                              completeActivity.mutate({
                                workspaceId: workspaceId!,
                                activityId: activity.id,
                              })
                            }
                          >
                            Mark complete
                          </ActionButton>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  {!selectedLead.revenueEnquiryId ? (
                    <form
                      className="button-row"
                      onSubmit={event => {
                        event.preventDefault();
                        linkRevenue.mutate({
                          workspaceId: workspaceId!,
                          leadId: selectedLead.id,
                          marketProfileId: Number(revenueProfileId),
                        });
                      }}
                    >
                      <select
                        aria-label="Revenue market profile"
                        value={revenueProfileId}
                        onChange={event =>
                          setRevenueProfileId(event.target.value)
                        }
                        required
                        disabled={!canWrite}
                      >
                        <option value="">
                          Profile with accepted agreement
                        </option>
                        {overview.data.profiles.map(profile => (
                          <option key={profile.id} value={profile.id}>
                            {profile.businessName}
                          </option>
                        ))}
                      </select>
                      <ActionButton
                        type="submit"
                        variant="secondary"
                        disabled={!canWrite || !revenueProfileId}
                      >
                        <Link2 className="size-4" />
                        Link revenue enquiry
                      </ActionButton>
                    </form>
                  ) : (
                    <Notice title="Revenue enquiry linked">
                      Enquiry #{selectedLead.revenueEnquiryId} is linked once.
                      No revenue or collection fact was generated by the link.
                    </Notice>
                  )}
                </div>
              ) : (
                <EmptyState
                  title="Nothing selected"
                  description="Choose a lead to assign, respond, schedule, or link it to revenue assurance."
                />
              )}
            </Panel>
          </div>
          <Panel>
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Approval and provider evidence</span>
                <h2>Campaign deployments</h2>
              </div>
            </div>
            {overview.data.deployments.length === 0 ? (
              <EmptyState
                title="No campaign deployment requests"
                description="Saved guided plans remain local until a second person approves a provider write."
              />
            ) : (
              <div className="deployment-list">
                {overview.data.deployments.map(deployment => (
                  <div className="evidence-row" key={deployment.id}>
                    <div className="issue-label">
                      <strong>
                        #{deployment.id} · {deployment.provider}
                      </strong>
                      <StatusBadge value={deployment.status} />
                    </div>
                    <span>
                      {String(deployment.plan.offer)} ·{" "}
                      {String(deployment.plan.dailyBudgetMinor)} minor units/day
                      · {String(deployment.plan.currency)}
                    </span>
                    <small>
                      Creative: {String(deployment.creativeSnapshot?.title ?? "legacy campaign shell")} ·
                      Independent reviewer: {String(deployment.creativeSnapshot?.reviewedBy ?? "not recorded")}
                    </small>
                    <small>
                      External campaign:{" "}
                      {deployment.externalCampaignId ?? String(deployment.providerResources?.externalCampaignId ?? "none")} ·
                      External ad: {String(deployment.providerResources?.externalAdId ?? "none")} ·
                      Complete paused chain: {deployment.providerResources?.chainComplete === true ? "yes" : "no"} ·
                      Provider call: {deployment.externalCallMade ? "yes" : "no"}
                    </small>
                    <small>
                      Acceptance is not active delivery. Paused structures, partial resources, spend, leads, and revenue are separate facts.
                    </small>
                    {deployment.failureReason ? (
                      <p>{deployment.failureReason}</p>
                    ) : null}
                    <div className="button-row">
                      {deployment.status === "waiting_review" &&
                      (deployment.requestedBy !== user?.id || user?.role === "admin") ? (
                        <ActionButton
                          disabled={!canWrite}
                          loading={approveDeployment.isPending}
                          onClick={() =>
                            approveDeployment.mutate({
                              workspaceId: workspaceId!,
                              deploymentId: deployment.id,
                            })
                          }
                        >
                          Approve paused creative/ad chain
                        </ActionButton>
                      ) : null}
                      {deployment.status === "waiting_review" &&
                      deployment.requestedBy === user?.id ? (
                        <ActionButton
                          variant="danger"
                          disabled={!canWrite}
                          onClick={() =>
                            cancelDeployment.mutate({
                              workspaceId: workspaceId!,
                              deploymentId: deployment.id,
                            })
                          }
                        >
                          Cancel request
                        </ActionButton>
                      ) : null}
                      {deployment.status === "accepted" ? (
                        <ActionButton
                          variant="secondary"
                          disabled={!canWrite}
                          onClick={() =>
                            verifyDeployment.mutate({
                              workspaceId: workspaceId!,
                              deploymentId: deployment.id,
                            })
                          }
                        >
                          Check the live page again
                        </ActionButton>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </>
      ) : null}
    </div>
  );
}
