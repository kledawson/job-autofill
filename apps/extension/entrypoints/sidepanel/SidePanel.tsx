import { EditableApplicationDetail } from '@/components/EditableApplicationDetail';
import { SidebarLayout } from '@/components/SidebarLayout';
import { SidebarSection } from '@/components/SidebarSection';
import { ApplicationQueue } from '@/components/ApplicationQueue';
import { PresetSelector } from '@/components/Presets';
import { ProfileAnswer } from '@/components/ProfileAnswer';
import { useEffect, useRef, useState } from 'react';
import { FieldReviewList } from '@/components/FieldReviewList';
import { ChatDraftCard } from '@/components/ChatDraftCard';
import { NeedsAnswerList } from '@/components/NeedsAnswerList';
import { CoverLetterDraft } from '@/components/CoverLetterDraft';
import { CHAT_PROVIDERS, onProviderSite } from '@/lib/chat-providers';
import { FreeResponsePicker } from '@/components/FreeResponsePicker';
import { chatProviderFor, type ChatProvider } from '@/lib/chat-providers';
import { browser } from 'wxt/browser';
import { useLiveQuery, usePublicSettings } from '@/components/hooks';
import { Button, cx, Notice, Select } from '@/components/ui';
import { db, getProfile } from '@/lib/db';
import { missingRequired } from '@/components/ProfileSections';
import { COVER_LETTER_FLOW_KEY, pageStatusKey, sendToBackground, type PageStatus } from '@/lib/messages';
import { ALL_SITES, detectPlatform, jobKey } from '@/lib/platforms';
import type { Application, ApplicationStatus } from '@/lib/types';
import { draftForCapture, MappingEditor } from '@/components/KnowledgeBase';
import { confirmDelete } from '@/components/confirm-delete';
import { BatchRemember } from '@/components/BatchRemember';
import type { CapturedAnswer, MappingDraft, ReviewField } from '@/lib/remembered-mappings';
import { applicationWorkflow, needReviewCount, showsFillResults } from '@/lib/application-workflow';
import type { QueueItem } from '@/lib/application-queue';

const STATUS_STYLE: Record<ApplicationStatus, string> = {
  Filling: 'bg-blue-50 text-blue-700 ring-blue-200',
  'Ready for review': 'bg-amber-50 text-amber-800 ring-amber-200',
  Submitted: 'bg-green-50 text-green-700 ring-green-200',
  Abandoned: 'bg-slate-100 text-slate-600 ring-slate-200',
};

function StatusPill({ status }: { status: ApplicationStatus }) {
  return (
    <span className={cx('inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', STATUS_STYLE[status])}>
      {status}
    </span>
  );
}

function useActiveTab() {
  const [tab, setTab] = useState<{ id?: number; url?: string }>({});
  useEffect(() => {
    let mounted = true, revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const [t] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
      if (mounted && request === revision) setTab({ id: t?.id, url: t?.url });
    };
    void refresh();
    browser.tabs.onActivated.addListener(refresh);
    browser.tabs.onUpdated.addListener(refresh);
    browser.windows.onFocusChanged.addListener(refresh);
    return () => {
      mounted = false;
      browser.tabs.onActivated.removeListener(refresh);
      browser.tabs.onUpdated.removeListener(refresh);
      browser.windows.onFocusChanged.removeListener(refresh);
    };
  }, []);
  return tab;
}

/** What the content script last reported for a tab, while the tab is still on the site that reported it. */
function usePageStatus(tabId: number | undefined, tabUrl: string | undefined) {
  type Stored = PageStatus & { origin: string; url?: string };
  const [stored, setStored] = useState<Stored | null>(null);
  useEffect(() => {
    setStored(null);
    if (tabId === undefined) return;
    let mounted = true, revision = 0;
    const key = pageStatusKey(tabId);
    void browser.storage.session.get(key).then((r) => {
      if (mounted && revision === 0) setStored((r[key] as Stored | undefined) ?? null);
    }).catch(() => undefined);
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && key in changes) { revision++; setStored((changes[key]!.newValue as Stored | undefined) ?? null); }
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => { mounted = false; browser.storage.onChanged.removeListener(onChanged); };
  }, [tabId]);
  let origin = '';
  try {
    origin = tabUrl ? new URL(tabUrl).origin : '';
  } catch {}
  return stored && stored.origin === origin && (!stored.url || stored.url === tabUrl) ? stored : null;
}

/**
 * Pages outside the known job sites need the optional all-sites permission. Chrome only shows its prompt
 * during a click, so this must be the first thing a click handler awaits.
 */
async function ensureAccess(url: string | undefined): Promise<boolean> {
  if (url && detectPlatform(url)) return true;
  try {
    return await browser.permissions.request({ origins: ALL_SITES });
  } catch {
    return false;
  }
}

const ACCESS_DENIED = 'To fill applications outside Greenhouse, Lever, Ashby, and Workday, allow Job Autofill to read the site.';

const when = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

type HistoryFilter = 'all' | 'review' | 'submitted';
const HISTORY_FILTERS: [HistoryFilter, string, ApplicationStatus?][] = [
  ['all', 'All'], ['review', 'Ready for review', 'Ready for review'], ['submitted', 'Submitted', 'Submitted'],
];

export default function SidePanel() {
  const { settings } = usePublicSettings();
  const profile = useLiveQuery(() => getProfile());
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const applications = useLiveQuery(() => {
    const status = HISTORY_FILTERS.find(f => f[0] === historyFilter)?.[2];
    const all = db.applications.orderBy('filledAt').reverse();
    return (status ? all.filter(a => a.status === status) : all).limit(50).toArray();
  }, [historyFilter]) ?? [];
  const { id: tabId, url: tabUrl } = useActiveTab();
  // History is intentionally bounded; the active job must survive more than 50 later fills.
  const tabApplications = useLiveQuery(() => tabId === undefined ? Promise.resolve([]) : db.applications.where('tabId').equals(tabId).sortBy('filledAt'), [tabId]);
  const current = tabApplications?.findLast(a => a.status !== 'Submitted') ?? tabApplications?.at(-1);
  const [coverLetterFlow, setCoverLetterFlow] = useState<{ applicationId: number; draft: string; promptText: string; expanded?: boolean } | null>(null);
  const [coverLetterExpanded, setCoverLetterExpanded] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () => void browser.storage.session.get(COVER_LETTER_FLOW_KEY).then(values => {
      if (active) setCoverLetterFlow((values[COVER_LETTER_FLOW_KEY] as typeof coverLetterFlow) ?? null);
    }).catch(() => undefined);
    load();
    const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && COVER_LETTER_FLOW_KEY in changes) setCoverLetterFlow((changes[COVER_LETTER_FLOW_KEY]?.newValue as typeof coverLetterFlow) ?? null);
    };
    browser.storage.onChanged.addListener(changed);
    return () => { active = false; browser.storage.onChanged.removeListener(changed); };
  }, []);
  const coverLetterOriginApp = useLiveQuery(() => coverLetterFlow?.applicationId ? db.applications.get(coverLetterFlow.applicationId) : Promise.resolve(undefined), [coverLetterFlow?.applicationId]);
  const pageStatus = usePageStatus(tabId, tabUrl);
  const queue = useLiveQuery(() => db.applicationQueue.get('current'));
  const [presetId, setPresetId] = useState<string>();
  const queueItem = queue && ['running', 'paused'].includes(queue.status) ? queue.items.find(i => i.tabId === tabId && !['submitted', 'skipped'].includes(i.state)) : undefined;
  const workflow = applicationWorkflow(current, queueItem);
  const onChatProvider = Object.values(CHAT_PROVIDERS).some(provider => onProviderSite(provider, tabUrl));
  const coverLetterApp = current?.id === coverLetterFlow?.applicationId ? current : coverLetterOriginApp;
  function openCoverLetterDraft() {
    setCoverLetterExpanded(true);
    if (current?.id) {
      void browser.storage.session.get(COVER_LETTER_FLOW_KEY).then(values => {
        const existing = values[COVER_LETTER_FLOW_KEY] as { applicationId?: number; draft?: string; promptText?: string } | undefined;
        if (existing?.applicationId !== current.id) {
          return browser.storage.session.set({ [COVER_LETTER_FLOW_KEY]: { applicationId: current.id, draft: '', promptText: '', jobDescription: current.jobDescription, expanded: true } });
        }
        return browser.storage.session.set({ [COVER_LETTER_FLOW_KEY]: { ...existing, jobDescription: (existing as { jobDescription?: string }).jobDescription || current.jobDescription, expanded: true } });
      }).catch(() => undefined);
    }
    requestAnimationFrame(() => document.getElementById('cover-letter-draft')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  const [error, setError] = useState('');
  const [tracking, setTracking] = useState(false);
  const [trackError, setTrackError] = useState('');
  const [trackResult, setTrackResult] = useState<{ note: string; sheetRow?: number; sheetError?: string } | null>(null);
  const [trackResultPage, setTrackResultPage] = useState<{ tabId: number; key: string }>();
  /** The tab and job where Fill this page was clicked. Its details show only there: another tab or application starts hidden. */
  const [shown, setShown] = useState<{ tabId: number; key: string }>();
  /** Set by Open and fill, whose new tab has no id yet: its details open once the application exists. */
  const [opened, setOpened] = useState(false);
  const here = tabId !== undefined && tabUrl ? { tabId, key: jobKey(tabUrl) } : undefined;
  // A reload clears what was filled: the page then looks as it did before the first fill.
  const showing = !!here && (!current || showsFillResults(current)) && ((shown?.tabId === here.tabId && shown.key === here.key) || !!queue?.items.some(i => i.tabId === here.tabId && i.applicationId === current?.id) || !!current && ['Ready for review', 'Submitted'].includes(current.status));
  useEffect(() => {
    if (opened && current && here) {
      setShown(here);
      setOpened(false);
    }
  }, [opened, current, here?.tabId, here?.key]);
  // A fill started by anything other than this panel's button (a message, shortcut or another panel) reports status while it runs.
  useEffect(() => {
    if (!here) return;
    const key = pageStatusKey(here.tabId);
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes[key]?.newValue) setShown(here);
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => browser.storage.onChanged.removeListener(onChanged);
  }, [here?.tabId, here?.key]);

  // Reveal attention once a new fill finishes, without reopening it on every manual edit.
  useEffect(() => {
    if (showing && workflow.canRemember && (current?.missingCount || current?.reviewFields?.length || current?.fieldFeedback?.some(f => f.status === 'review'))) {
      void browser.storage.local.set({ 'sidebarSection:review': true }).catch(() => undefined);
    }
  }, [showing, current?.id, workflow.canRemember]);

  async function fillThisPage() {
    setError('');
    if (!presetId) return;
    if (!(await ensureAccess(tabUrl))) return setError(ACCESS_DENIED);
    if (here) setShown(here);
    const res = queueItem && queue
      ? await sendToBackground('queueAction', { token: queue.token, itemId: queueItem.id, action: queueItem.waitingFor ? 'open' : 'retry' })
      : await sendToBackground('fillActiveTab', { presetId });
    if (!res.ok) {
      setShown(undefined);
      setError(res.error);
    }
  }

  async function addAppliedPosition() {
    if (!tabUrl || !/^https?:\/\//i.test(tabUrl) || tracking) return;
    const requestedPage = here;
    if (requestedPage) setTrackResultPage(requestedPage);
    setTrackError('');
    setTrackResult(null);
    await ensureAccess(tabUrl).catch(() => false);
    setTracking(true);
    const res = await sendToBackground('trackApplication', { url: tabUrl });
    setTracking(false);
    if (!res.ok) return setTrackError(res.error);
    setTrackResult({ note: res.note, sheetRow: res.sheetRow, sheetError: res.sheetError });
  }

  function AppliedPositionButton() {
    return <div className="space-y-2">
      <Button type="button" variant="secondary" className="w-full" disabled={!tabUrl || !/^https?:\/\//i.test(tabUrl) || tracking} onClick={addAppliedPosition}>
        {tracking ? 'Adding to spreadsheet…' : 'Add applied position to spreadsheet'}
      </Button>
    </div>;
  }

  const showTrackFeedback = !!here && trackResultPage?.tabId === here.tabId && trackResultPage.key === here.key;

  return (
    <div className="flex min-h-screen flex-col gap-2 p-3 text-sm">
      <div id="sidebar-fill" className="sticky top-0 z-20 -mx-3 -mt-3 space-y-2 border-b border-slate-200 bg-slate-50 px-3 pb-3 pt-3">
      <header className="flex items-center gap-2">
        <img src="/icon/32.png" alt="" className="size-6" />
        <h1 className="flex-1 text-base font-semibold">Job Autofill</h1>
        <Button variant="ghost" className="px-2 py-1" onClick={() => browser.runtime.openOptionsPage()}>
          Settings
        </Button>
      </header>

      <section aria-label="Fill this page" className="space-y-2">
        {settings && !settings.onboardingComplete && <p className="text-xs text-slate-600">New here? <button className="font-medium text-indigo-700 underline" onClick={() => browser.tabs.create({ url: browser.runtime.getURL('/onboarding.html') })}>Continue setup</button> to add your profile.</p>}
        <PresetSelector onSelected={setPresetId} locked={queueItem ? queue?.presetName ?? '' : undefined} />
        <FreeResponsePicker settings={settings} />
        <Button className="w-full" disabled={!presetId} onClick={fillThisPage}>
          {queueItem && ['opening', 'filling'].includes(queueItem.state) ? 'Restart autofill' : 'Fill this page'}
        </Button>
        {!showing && <AppliedPositionButton />}
        {error && <Notice tone="error">{error}</Notice>}
      </section>
      </div>
      <ChatDraftCard>
        {coverLetterApp && ((current?.id === coverLetterApp.id && showing) || (onChatProvider && !!coverLetterFlow)) &&
          <CoverLetterDraft key={coverLetterApp.id} app={coverLetterApp} settings={settings} open={coverLetterExpanded || coverLetterFlow?.expanded === true} onClose={() => { setCoverLetterExpanded(false); void browser.storage.session.get(COVER_LETTER_FLOW_KEY).then(values => { const flow = values[COVER_LETTER_FLOW_KEY] as Record<string, unknown> | undefined; if (flow?.applicationId === coverLetterApp.id) void browser.storage.session.set({ [COVER_LETTER_FLOW_KEY]: { ...flow, expanded: false } }); }).catch(() => undefined); }} flowActive={!!coverLetterFlow && coverLetterFlow.applicationId === coverLetterApp.id} />}
      </ChatDraftCard>
      <section id="current-page-review" aria-label="Current page review" className="scroll-mt-40 rounded-xl border border-slate-200 bg-white p-3 shadow-sm" hidden={!showing}>
        {showing &&
          (queueItem?.state === 'needs-action' && !current ? <PageStatusBox status={{ title: workflow.title, lines: [queueItem.note || 'Finish this step on the website, then retry autofill.'], tone: 'attention' }} /> : current ? (
            <>
            <ApplicationSummary key={current.id} app={current} pageStatus={pageStatus} sheetUrl={settings?.sheetUrl} chat={chatProviderFor(settings?.answerSource)} onOpenCoverLetter={openCoverLetterDraft}
              queueItem={queueItem}
              queueEntry={queueItem && queue ? { token: queue.token, itemId: queueItem.id, ready: queueItem.state === 'review', autoDetectSubmission: queue.autoDetectSubmission } : undefined} />
            </>
          ) : (
            <PageStatusBox status={pageStatus ?? { title: 'Filling application…', lines: ['Looking for the form.'], tone: 'working' }} />
          ))}
      </section>
      {showTrackFeedback && <div className="space-y-2">
        {trackError && <Notice tone="error">{trackError}</Notice>}
        {trackResult && <>
          <Notice tone="info">Applied position recorded. {trackResult.note}</Notice>
          {trackResult.sheetRow && settings?.sheetUrl ? <Notice tone="success">Added to your sheet (row {trackResult.sheetRow}). <a className="underline" href={`${settings.sheetUrl}#range=A${trackResult.sheetRow}`} target="_blank" rel="noreferrer">Open sheet</a></Notice> : trackResult.sheetError ? <Notice tone="warn">Sheet not updated: {trackResult.sheetError}</Notice> : null}
        </>}
      </div>}
      <SidebarLayout>
      <SidebarSection id="queue" title="Application Queue" defaultOpen summary={queue && !['stopped','complete'].includes(queue.status) ? queue.mode === 'continuous' ? 'Next job after each finish' : 'Batch ' + (queue.batch || 1) : undefined}>
        <ApplicationQueue presetId={presetId} activeTabId={tabId} />
      </SidebarSection>
      <SidebarSection id="review" title="Review & Remember" summary={showing && current ? current.status === 'Submitted' ? 'Completed' : (current.reviewFields?.filter(field => field.answered).length || 0) + ' ready to save · ' + current.missingCount + ' need you' : undefined}>
        {showing && current ? <ApplicationReview key={current.id} app={current} canRemember={workflow.canRemember} /> : <p className="text-xs text-slate-500">Fill an application to review missing questions and remember answers here.</p>}
      </SidebarSection>
      <SidebarSection id="setup" title="Setup & Connections">
        <div className="space-y-2 text-xs text-slate-600">
          <p>{settings?.onboardingComplete ? profile && missingRequired(profile).length ? missingRequired(profile).length + ' required profile fields missing.' : 'Your profile is ready.' : 'Finish setup to add your profile.'}</p>
          {!settings?.onboardingComplete && <button className="text-indigo-700 underline" onClick={() => browser.tabs.create({ url: browser.runtime.getURL('/onboarding.html') })}>Continue setup</button>}
          <a className="block text-indigo-700 underline" href={browser.runtime.getURL('/options.html#profile' as never)} target="_blank" rel="noreferrer">Edit profile</a>
          <p>Free responses: {chatProviderFor(settings?.answerSource) ? `Drafted in ${chatProviderFor(settings?.answerSource)!.name}` : settings?.answerSource === 'gemini-api' ? settings.hasGeminiKey ? 'Gemini API' : 'Gemini API (no key yet)' : 'Answered by you'}</p>
          <p>Google Sheets Application Tracking: {settings?.sheetUrl ? `Connected - ${settings.sheetTitle || 'Google spreadsheet'}` : 'Not connected'}</p>
          <p>Google Docs Cover Letter: {settings?.docsUrl ? `Connected - ${settings.docsTitle || 'Google Doc'}` : 'Not connected'}</p>
          <a className="block text-indigo-700 underline" href={browser.runtime.getURL('/options.html#connections' as never)} target="_blank" rel="noreferrer">Manage connections</a>
        </div>
      </SidebarSection>
      <SidebarSection id="history" title="Applications" summary={String(applications.length)}>
      <section>
        <div className="mb-2 flex items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            Show
            <Select className="w-auto" aria-label="Filter applications by status" options={HISTORY_FILTERS.map(f => [f[0], f[1]] as [string, string])} value={historyFilter} onChange={e => setHistoryFilter(e.target.value as HistoryFilter)} />
          </label>
          <div className="flex shrink-0 items-center gap-3">
            {applications.length > 0 && (
              <button
                type="button"
                className="whitespace-nowrap text-xs font-medium text-red-700 underline focus-visible:ring-2 focus-visible:ring-indigo-500"
                onClick={async () => {
                  const filter = HISTORY_FILTERS.find(f => f[0] === historyFilter);
                  const status = filter?.[2];
                  const total = status ? await db.applications.where('status').equals(status).count() : await db.applications.count();
                  const noun = `application${total === 1 ? '' : 's'}`;
                  const [title, detail] = status
                    ? [`Delete ${total} "${filter![1]}" ${noun}?`, `Only "${filter![1]}" applications will be removed, including older ones that are not shown. Other statuses are kept. Your Google Sheet is not changed.`]
                    : [`Delete all ${total} ${noun}?`, 'Every application will be removed from this list, including older ones that are not shown. Your Google Sheet is not changed.'];
                  if (!(await confirmDelete(title, detail, 'Delete all'))) return;
                  const res = await sendToBackground('clearApplications', { status });
                  if (!res.ok) setError(res.error);
                }}
              >
                Clear all
              </button>
            )}
            {settings?.sheetUrl && (
              <a className="whitespace-nowrap text-xs font-medium text-indigo-700 underline" href={settings.sheetUrl} target="_blank" rel="noreferrer">
                Open sheet
              </a>
            )}
          </div>
        </div>
        {applications.length === 0 ? (
          <p className="text-slate-500">{historyFilter === 'all' ? 'Applications you fill show up here.' : 'No applications match this filter.'}</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {applications.map((a) => (
              <li key={a.id} data-application-id={a.id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <EditableApplicationDetail applicationId={a.id} field="role" value={a.role} href={a.url} />
                  <div className="text-xs">
                    <EditableApplicationDetail applicationId={a.id} field="company" value={a.company} />
                    <EditableApplicationDetail applicationId={a.id} field="location" value={a.location} />
                    <span className="text-slate-500">{a.presetName ? a.presetName + ' · ' : ''}{when(a.filledAt)}</span>
                  </div>
                  {a.sheetSyncPending && <p role="status" className="text-xs text-slate-500">Updating sheet…</p>}
                  {a.status === 'Submitted' && !a.sheetRow && !a.sheetSyncPending && !a.sheetError && settings?.sheetUrl && (
                    <button type="button" className="text-xs font-medium text-indigo-700 underline" onClick={async () => {
                      const res = await sendToBackground('retrySheet', { applicationId: a.id! });
                      if (!res.ok) setError(res.error);
                    }}>Add to spreadsheet</button>
                  )}
                  {a.sheetError && <div className="text-xs text-amber-700"><p>Submitted · Sheet sync needs retry: {a.sheetError}</p><button className="font-medium underline" onClick={async () => { const res = await sendToBackground('retrySheet', { applicationId: a.id! }); if (!res.ok) setError(res.error); }}>Retry sheet sync</button></div>}
                </div>
                <StatusPill status={a.status} />
                <button
                  type="button"
                  className="shrink-0 rounded-md px-1.5 py-1 text-slate-400 hover:bg-red-50 hover:text-red-700 focus-visible:ring-2 focus-visible:ring-indigo-500"
                  aria-label={`Delete ${a.role || 'application'} at ${a.company} from this list`}
                  title="Delete from this list"
                  onClick={async () => {
                    if (!(await confirmDelete('Delete this application?', `${a.role || 'Untitled role'} at ${a.company} will be removed from this list. Your Google Sheet is not changed.`, 'Delete'))) return;
                    const res = await sendToBackground('deleteApplication', { applicationId: a.id! });
                    if (!res.ok) setError(res.error);
                  }}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      </SidebarSection>
      </SidebarLayout>
    </div>
  );
}

function Stat({ value, label, color, className }: { value: number; label: string; color: string; className?: string }) {
  return (
    <div className={cx("rounded-lg bg-slate-50 px-2 py-2", className)}>
      <p className={cx('text-lg font-semibold', color)}>{value}</p>
      <p className="text-xs text-slate-500">{label}</p>
    </div>
  );
}

function PageStatusBox({ status, hideTitle }: { status: PageStatus; hideTitle?: boolean }) {
  if (hideTitle && !status.lines.length) return null;
  return (
    <div className="space-y-0.5 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700" role="status">
      {!hideTitle && (
        <p className="flex items-center gap-2 font-semibold text-slate-800">
          <span className={cx('size-2 shrink-0 rounded-full', status.tone === 'working' ? 'bg-blue-600' : status.tone === 'attention' ? 'bg-amber-500' : 'bg-green-600')} />
          {status.title}
        </p>
      )}
      {status.lines.map((l, i) => (
        <p key={i}>{l}</p>
      ))}
    </div>
  );
}

function ApplicationSummary({ app, pageStatus, sheetUrl, queueItem, queueEntry, chat, onOpenCoverLetter }: { app: Application; pageStatus: PageStatus | null; sheetUrl?: string; queueItem?: QueueItem; queueEntry?: { token: string; itemId: string; ready: boolean; autoDetectSubmission?: boolean }; chat?: ChatProvider; onOpenCoverLetter?: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const workflow = applicationWorkflow(app, queueItem);
  const attentionCount = needReviewCount(app);
  const optionalCount = app.fieldFeedback?.filter(field => field.status === 'optional').length ?? 0;
  return (
    <div className="space-y-2">
      <div className="relative">
        <div className="w-full min-w-0">
          <div className="pr-24"><EditableApplicationDetail applicationId={app.id} field="role" value={app.role} /></div>
          <div className="flex w-full min-w-0 items-center justify-between gap-2">
            <EditableApplicationDetail applicationId={app.id} field="company" value={app.company} />
            <div className="shrink-0 text-right text-slate-500"><EditableApplicationDetail applicationId={app.id} field="location" value={app.location} /></div>
          </div>
        </div>
        <span className={cx('absolute right-0 top-0 inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', workflow.writing ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-700')}>{workflow.title}</span>
      </div>

      {/* The pill already names the status, so a matching title is left out. */}
      {workflow.writing && pageStatus?.tone === 'working' && <PageStatusBox status={pageStatus} hideTitle={pageStatus.title === app.status} />}
      {!workflow.writing && (
        <div className="grid grid-cols-2 gap-2 text-center">
          <Stat value={app.filledCount} label="Autofilled" color="text-green-700" />
          <Stat value={attentionCount} label="Needs Review" color="text-red-700" />
          <Stat value={optionalCount} label="Optional" color="text-amber-600" />
          <Stat value={app.aiAnswers} label="AI-written" color="text-blue-700" />
        </div>
      )}
      {!workflow.writing && app.status === 'Ready for review' && <NeedsAnswerList app={app} chat={chat} disabled={busy} onOpenCoverLetter={onOpenCoverLetter} />}
      {!workflow.writing && pageStatus && <PageStatusBox status={pageStatus} hideTitle={pageStatus.title === app.status} />}
      {!workflow.writing && app.resumeName && <p className="text-xs text-slate-500">Resume: {app.resumeName}</p>}

      {app.submissionIssue === 'validation' && <Notice tone="warn">Submission needs attention. Fix the website’s missing or invalid answers, then submit again. This application has stayed open.</Notice>}
      {workflow.canConfirmSubmission && app.sheetSyncPending && <p role="status" className="text-xs text-slate-600">Adding to spreadsheet…</p>}
      {workflow.canConfirmSubmission && app.sheetRow && <Notice tone="success">Application added to spreadsheet.</Notice>}
      {workflow.canConfirmSubmission && (
        <>
          {queueEntry?.autoDetectSubmission && ['greenhouse', 'lever', 'ashby'].includes(app.platform) && <p className="text-xs text-slate-500">Save Memories before submitting on the website. Recognized success confirmations close this tab; use Submitted below if detection misses it.</p>}
          {(!app.sheetRow || queueEntry) && <Button
            className="w-full" disabled={busy}
            onClick={async () => {
              setBusy(true); setError('');
              try {
                const res = await sendToBackground('markSubmitted', { applicationId: app.id! });
                if (!res.ok) setError(res.error);
              }
              catch { setError('Could not confirm submission. Try again.'); } finally { setBusy(false); }
            }}
          >
            {busy ? 'Confirming…' : queueEntry ? 'Submitted — close tab' : app.sheetRow ? 'Confirm submission' : 'Add applied position to spreadsheet'}
          </Button>}
          {app.sheetRow && !queueEntry && <button type="button" className="text-xs text-indigo-700 underline" disabled={busy}
            onClick={async () => {
              setBusy(true); setError('');
              try {
                const res = await sendToBackground('markSubmitted', { applicationId: app.id! });
                if (!res.ok) setError(res.error);
              } catch { setError('Could not confirm submission. Try again.'); }
              finally { setBusy(false); }
            }}>Confirm submission in tracker</button>}
        </>
      )}
      {workflow.writing && <p className="text-xs text-slate-500">Known answers fill first. Optional AI responses may take longer.</p>}
      {workflow.phase === 'blocked' && queueItem?.note && <Notice tone="warn">{queueItem.note} Use the queue's Retry autofill action to continue.</Notice>}
      {app.status === 'Submitted' && !app.sheetRow && !app.sheetSyncPending && !app.sheetError && sheetUrl && (
        <Button variant="secondary" className="w-full" disabled={busy} onClick={async () => {
          setBusy(true); setError('');
          try {
            const res = await sendToBackground('retrySheet', { applicationId: app.id! });
            if (!res.ok) setError(res.error);
          } catch { setError('Could not add the application to the sheet.'); }
          finally { setBusy(false); }
        }}> {busy ? 'Adding to spreadsheet…' : 'Add applied position to spreadsheet'} </Button>
      )}
      {app.sheetSyncPending && <p role="status" className="text-xs text-slate-600">Submitted · Updating your sheet…</p>}
      {app.status === 'Submitted' && app.sheetRow && sheetUrl && (
        <Notice tone="success">
          Application added to spreadsheet (row {app.sheetRow}).{' '}
          <a className="underline" href={`${sheetUrl}#range=A${app.sheetRow}`} target="_blank" rel="noreferrer">
            Open sheet
          </a>
        </Notice>
      )}
      {app.sheetError && (
        <>
          <Notice tone="warn">Sheet not updated: {app.sheetError}</Notice>
          {(app.status === 'Submitted' || app.sheetConfirmedAt) && (
            <Button
              variant="secondary"
              className="w-full"
              onClick={async () => {
                const res = await sendToBackground('retrySheet', { applicationId: app.id! });
                if (!res.ok) setError(res.error);
              }}
            >
              Retry adding to sheet
            </Button>
          )}
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}

function ApplicationReview({ app, canRemember }: { app: Application; canRemember: boolean }) {
  const [showMissing, setShowMissing] = useState(true);
  const [error, setError] = useState('');
  const [teaching, setTeaching] = useState<{ capture: CapturedAnswer; initial: MappingDraft; id?: number }>();
  const [remembered, setRemembered] = useState('');
  const [capturing, setCapturing] = useState<string>();
  const [batch, setBatch] = useState<{ captures: CapturedAnswer[]; skipped: { label: string; reason: string }[] }>();
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!teaching && !batch) return;
    requestAnimationFrame(() => { editor.current?.scrollIntoView({ block: 'nearest' }); editor.current?.focus({ preventScroll: true }); });
  }, [teaching?.capture.captureId, batch]);
  const context = { platform: app.platform, company: app.company, url: app.url };
  async function showField(token: string) {
    setError('');
    try {
      const result = await sendToBackground('showApplicationField', { applicationId: app.id!, token });
      if (!result.ok) throw new Error(result.error);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not locate the field.'); }
  }
  async function remember(field: ReviewField, suggestion = false) {
    setCapturing(field.token); setError(''); setRemembered('');
    try {
      const res = await sendToBackground('capturePageAnswer', { applicationId: app.id!, token: field.token,
        ...(suggestion ? { suggestionId: field.suggestionId } : {}) });
      if (!res.ok) throw new Error(res.error);
      setTeaching({ capture: res.capture, id: res.suggestion?.id, initial: res.suggestion ?
        { ...res.suggestion, aliases: [...new Set([...res.suggestion.aliases, res.capture.label])] } :
        draftForCapture(res.capture, context) });
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not capture this answer.'); }
    finally { setCapturing(undefined); }
  }
  const reviewFields = app.reviewFields ?? [];
  const answered = reviewFields.filter(f => f.answered);
  async function rememberAll() {
    setCapturing('all'); setError(''); setRemembered('');
    try {
      const result = await sendToBackground('capturePageAnswers', { applicationId: app.id!, tokens: answered.slice(0, 100).map(f => f.token) });
      if (!result.ok) throw new Error(result.error);
      setBatch({ captures: result.captures, skipped: result.skipped });
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not read the answered questions.'); }
    finally { setCapturing(undefined); }
  }
  return (
    <div className="space-y-2">
      <p className="truncate text-xs text-slate-500" title={app.role}>{app.role} · {app.company}</p>
      {app.status === 'Submitted' && <p className="text-xs text-slate-600">Application submitted. Save reusable answers before submitting your next application.</p>}
      {app.status !== 'Submitted' && !teaching && !batch && (app.missingLabels.length > 0 || reviewFields.length > 0 || !!app.fieldFeedback?.length) && (
        <div>
          <Button className="mb-3 w-full" variant={answered.length ? 'primary' : 'secondary'} disabled={!answered.length || !!capturing || !canRemember} onClick={() => void rememberAll()}>{capturing === 'all' ? 'Reading answered questions…' : `Save all answered questions (${Math.min(answered.length, 100)})`}</Button>
          <p className="mb-2 text-xs text-slate-500">Answer on the website → review the captured answer → confirm Save to Profile or Memory.{answered.length > 100 ? ' Save up to 100 questions per batch.' : ''}</p>
          <button className="text-xs font-medium text-slate-600 underline" onClick={() => setShowMissing((s) => !s)}>
            {showMissing ? 'Hide' : 'Show'} questions to review
          </button>
          {showMissing && (
            <FieldReviewList app={app} disabled={!canRemember} capturing={capturing} onShow={token => void showField(token)} onRemember={(field, suggestion) => void remember(field, suggestion)} />
          )}
        </div>
      )}

      {(batch || teaching) && <div ref={editor} tabIndex={-1} role="region" aria-label="Review save destination" className="rounded-lg focus-visible:ring-2 focus-visible:ring-indigo-500">
      {batch && <BatchRemember applicationId={app.id!} context={context} {...batch} onCancel={() => setBatch(undefined)} onSaved={(note, count) => { setBatch(undefined); setRemembered(note); }} />}
      {teaching && (
        <div className="space-y-3 border-t border-slate-200 pt-3">
          {teaching.capture.profileUpdate ? <ProfileAnswer capture={teaching.capture} applicationId={app.id!} onCancel={() => setTeaching(undefined)} onSaved={note => { setTeaching(undefined); setRemembered(note); }} /> : <MappingEditor key={teaching.capture.captureId} id={teaching.id} capture={teaching.capture} context={context} initial={teaching.initial}
            onCancel={() => setTeaching(undefined)} onSaved={async mappingId => {
              const res = await sendToBackground('applySavedAnswer', { applicationId: app.id!, token: teaching.capture.token, captureId: teaching.capture.captureId, mappingId });
              setTeaching(undefined);
              if (!res.ok) { setError(`Answer saved, but could not apply: ${res.error}`); return; }
              setRemembered(res.note);
            }} />}
        </div>
      )}
      </div>}
      {remembered && <div role="status"><Notice tone="success">{remembered}</Notice></div>}

      <a className="text-xs text-indigo-700 underline" href={browser.runtime.getURL('/options.html#memories' as never)} target="_blank" rel="noreferrer">Manage Memories in Settings</a>

      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
