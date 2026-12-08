/** App shell: phases (welcome → kit → locked → unlocked), hash routes, banners. */
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { type AppConfig, configProblems, loadConfig, loadSettings, NETWORK_LABEL, type UserSettings } from '../config';
import type { Hex } from '../core/bytes';
import { applyUpdate, requestPersistentStorage, useUpdateReady } from '../pwa';
import { loadProfile, type Profile } from '../vault/onboarding';
import type { VaultSession } from '../vault/session';
import { AppMark, Icon, type IconName } from './components/icons';
import { Notice, Progress } from './components/ui';
import { go, useHashRoute, type Vault, VaultContext } from './lib';
import { FileDetail } from './views/FileDetail';
import { FilesView } from './views/Files';
import { FoldersView } from './views/Folders';
import { IdentityView } from './views/Identity';
import { RecoveryKit, Restore, Unlock, Welcome } from './views/Onboarding';
import { ShareView, VerifyView } from './views/Public';
import { SettingsView } from './views/Settings';
import { SharesView } from './views/Shares';

type Phase =
  | { k: 'loading' }
  | { k: 'welcome' }
  | { k: 'kit'; session: VaultSession; recoveryKey: string; warnings: string[] }
  | { k: 'locked'; profile: Profile }
  | { k: 'unlocked'; session: VaultSession };

const NAV: { id: string; label: string; short: string; icon: IconName }[] = [
  { id: 'files', label: 'Files', short: 'Files', icon: 'doc' },
  { id: 'folders', label: 'Folders', short: 'Folders', icon: 'folder' },
  { id: 'shares', label: 'Shared Links', short: 'Shared', icon: 'link' },
  { id: 'identity', label: 'Identity', short: 'Identity', icon: 'idcard' },
  { id: 'settings', label: 'Settings', short: 'Settings', icon: 'gear' },
];

export function App() {
  const config = useMemo(loadConfig, []);
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings(config));
  const [phase, setPhase] = useState<Phase>({ k: 'loading' });
  const [profile, setProfile] = useState<Profile | null>(null);
  const [version, setVersion] = useState(0);
  const route = useHashRoute();
  const problems = configProblems(config);

  const refreshProfile = useCallback(async () => {
    const p = (await loadProfile(config)) ?? null;
    setProfile(p);
    return p;
  }, [config]);

  useEffect(() => {
    refreshProfile().then((p) => setPhase(p ? { k: 'locked', profile: p } : { k: 'welcome' }));
  }, [refreshProfile]);

  // Like a navigation push: every new screen starts at the top.
  const routeKey = route.join('/');
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on purpose whenever the screen changes
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [routeKey, phase.k]);

  const unlocked = (session: VaultSession) => {
    requestPersistentStorage();
    setPhase({ k: 'unlocked', session });
    void refreshProfile();
    if (route[0] === 'restore' || route.length === 0) go('files');
  };

  const lock = useCallback(() => {
    refreshProfile().then((p) => setPhase(p ? { k: 'locked', profile: p } : { k: 'welcome' }));
    go('');
  }, [refreshProfile]);

  // Public pages work without a vault.
  if (route[0] === 's' && route[1]) {
    return (
      <Frame config={config} narrow>
        <ShareView config={config} settings={settings} fragment={route[1]} />
      </Frame>
    );
  }
  if (route[0] === 'verify') {
    return (
      <Frame config={config} narrow {...(phase.k === 'unlocked' ? { session: phase.session, onLock: lock, active: 'verify' } : {})}>
        <VerifyView config={config} />
      </Frame>
    );
  }

  let body: ReactNode;
  if (problems.length) {
    body = (
      <Notice tone="error" title="This copy of the app is not set up correctly">
        <ul>
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </Notice>
    );
  } else if (phase.k === 'loading') {
    body = <Progress label="Loading…" />;
  } else if (route[0] === 'restore' && phase.k !== 'unlocked' && phase.k !== 'kit') {
    body = <Restore config={config} settings={settings} profile={profile} onUnlocked={unlocked} />;
  } else if (phase.k === 'welcome') {
    body = (
      <Welcome
        config={config}
        settings={settings}
        onCreated={(r) => setPhase({ k: 'kit', session: r.session, recoveryKey: r.recoveryKey, warnings: r.warnings })}
      />
    );
  } else if (phase.k === 'kit') {
    body = (
      <RecoveryKit
        config={config}
        address={phase.session.address}
        recoveryKey={phase.recoveryKey}
        warnings={phase.warnings}
        onDone={() => unlocked(phase.session)}
      />
    );
  } else if (phase.k === 'locked') {
    body = (
      <Unlock
        config={config}
        settings={settings}
        profile={phase.profile}
        onUnlocked={unlocked}
        onForgotten={() => {
          setProfile(null);
          setPhase({ k: 'welcome' });
        }}
      />
    );
  } else {
    const vault: Vault = {
      config,
      settings,
      updateSettings: setSettings,
      session: phase.session,
      replaceSession: (s) => {
        setPhase({ k: 'unlocked', session: s });
        void refreshProfile();
        setVersion((v) => v + 1);
      },
      lock,
      version,
      changed: () => setVersion((v) => v + 1),
    };
    return (
      <VaultContext.Provider value={vault}>
        <Frame config={config} session={phase.session} onLock={lock} active={route[0] ?? 'files'}>
          <VaultRoutes route={route} />
        </Frame>
      </VaultContext.Provider>
    );
  }
  return (
    <Frame config={config} narrow>
      {body}
    </Frame>
  );
}

function VaultRoutes({ route }: { route: string[] }) {
  switch (route[0]) {
    case 'files':
      return route[1] ? <FileDetail commitment={route[1] as Hex} /> : <FilesView />;
    case 'folders':
      return <FoldersView />;
    case 'shares':
      return <SharesView />;
    case 'identity':
      return <IdentityView />;
    case 'settings':
      return <SettingsView />;
    default:
      return <FilesView />;
  }
}

function Frame({
  config,
  children,
  narrow,
  session,
  onLock,
  active,
}: {
  config: AppConfig;
  children: ReactNode;
  narrow?: boolean;
  session?: VaultSession;
  onLock?: () => void;
  active?: string;
}) {
  const kind = session?.ctx.account.kind;
  const updateReady = useUpdateReady();
  const netShort =
    config.network === 'base' ? 'Live' : config.network === 'base-sepolia' ? 'Test network' : config.network === 'local' ? 'Local' : 'Demo';
  const banners = (
    <>
      {updateReady ? (
        <div className="mode-banner update">
          <Icon name="refresh" size={17} stroke={2} />
          <span>A new version of Vaultmark is ready.</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={applyUpdate}>
            Update
          </button>
        </div>
      ) : null}
      {config.network === 'demo' ? (
        <div className="mode-banner">
          <Icon name="info" size={17} stroke={2} />
          Demo mode: proofs are recorded only in this browser. They are not public and cannot be checked by anyone else.
        </div>
      ) : config.network !== 'base' ? (
        <div className="mode-banner">
          <Icon name="info" size={17} stroke={2} />
          Test network: proofs made here have no lasting or legal value.
        </div>
      ) : null}
      {kind === 'recovery-key' ? (
        <div className="mode-banner warn">
          <Icon name="key" size={17} stroke={2} />
          <span>
            You are signed in with your Recovery Key. <a href="#/settings">Add a passkey on this device</a>.
          </span>
        </div>
      ) : kind === 'read-only' ? (
        <div className="mode-banner warn">
          <Icon name="lock" size={17} stroke={2} />
          <span>
            This browser can open your files but cannot record new proofs.{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                onLock?.();
                setTimeout(() => go('restore'), 0);
              }}
            >
              Use your Recovery Key
            </button>{' '}
            once, then add a passkey.
          </span>
        </div>
      ) : null}
    </>
  );

  // Signed out, or public pages: a single centred column.
  if (!session) {
    return (
      <div className="app">
        <header className="public-top">
          <a className="brand" href="#/">
            <AppMark size="sm" />
            Vaultmark
          </a>
          <span className="net-chip" title={NETWORK_LABEL[config.network]}>
            {netShort}
          </span>
        </header>
        <main className="main narrow-main public-main">
          {banners}
          {children}
        </main>
        <footer className="footer">
          Open source (Apache-2.0) · Files are fingerprinted and encrypted on your device · <a href="#/verify">Check a proof</a>
        </footer>
      </div>
    );
  }

  return (
    <div className="app shell">
      <nav className="sidebar" aria-label="Main">
        <a className="brand" href="#/files">
          <AppMark size="md" />
          Vaultmark
        </a>
        {NAV.map((n) => (
          <a key={n.id} href={`#/${n.id}`} className={`side-link${active === n.id ? ' on' : ''}`} aria-current={active === n.id ? 'page' : undefined}>
            <Icon name={n.icon} />
            {n.label}
          </a>
        ))}
        <div className="side-foot">
          <a className={`side-link${active === 'verify' ? ' on' : ''}`} href="#/verify">
            <Icon name="shield" />
            Check a Proof
          </a>
          {onLock ? (
            <button type="button" className="side-link" onClick={onLock}>
              <Icon name="lock" />
              Lock
            </button>
          ) : null}
          <span className={`net-chip${config.network === 'base' ? ' live' : ''}`} title={NETWORK_LABEL[config.network]}>
            {netShort}
          </span>
        </div>
      </nav>
      <div className="content">
        <header className="topbar">
          <a className="brand" href="#/files">
            <AppMark size="sm" />
            Vaultmark
          </a>
          <span className={`net-chip${config.network === 'base' ? ' live' : ''}`} title={NETWORK_LABEL[config.network]}>
            {netShort}
          </span>
          {onLock ? (
            <button type="button" className="icon-btn muted" onClick={onLock} aria-label="Lock" title="Lock">
              <Icon name="lock" />
            </button>
          ) : null}
        </header>
        <main className={`main${narrow ? ' narrow-main' : ''}`}>
          {banners}
          {children}
        </main>
      </div>
      <nav className="tabbar" aria-label="Main">
        {NAV.map((n) => (
          <a key={n.id} href={`#/${n.id}`} className={`tab${active === n.id ? ' on' : ''}`} aria-current={active === n.id ? 'page' : undefined}>
            <Icon name={n.icon} size={25} stroke={active === n.id ? 2.1 : 1.7} />
            {n.short}
          </a>
        ))}
      </nav>
    </div>
  );
}
