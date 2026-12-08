/** "Add to Home Screen": install row for Settings, a dismissible hint, and iPhone instructions. */
import { useState } from 'react';
import { type InstallMode, promptInstall, useInstallMode } from '../../pwa';
import { AppMark } from './icons';
import { Button, Group, Row, Sheet } from './ui';

const HINT_KEY = 'firstheld:install-hint-dismissed';

function useInstall() {
  const mode = useInstallMode();
  const [sheet, setSheet] = useState(false);
  const start = () => (mode === 'prompt' ? void promptInstall() : setSheet(true));
  const ui = sheet ? <InstallSheet mode={mode} onClose={() => setSheet(false)} /> : null;
  return { mode, start, ui };
}

export function InstallRow() {
  const { mode, start, ui } = useInstall();
  return (
    <>
      {mode === 'installed' ? (
        <Row icon="check" title="Installed on this device" />
      ) : (
        <Row icon="plus" tone="accent" title="Add to Home Screen" subtitle="Opens like an app, works offline" onClick={start} />
      )}
      {ui}
    </>
  );
}

/** Shown on phones until installed or dismissed. */
export function InstallHint() {
  const { mode, start, ui } = useInstall();
  const [hidden, setHidden] = useState(() => localStorage.getItem(HINT_KEY) === '1');
  const phone = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  if (hidden || mode === 'installed' || (!phone && mode !== 'prompt')) return ui;
  const dismiss = () => {
    localStorage.setItem(HINT_KEY, '1');
    setHidden(true);
  };
  return (
    <>
      <Group>
        <div className="install-hint">
          <AppMark size="md" />
          <div className="row-main">
            <strong>Add Firstheld to your Home Screen</strong>
            <span className="row-sub">It opens like an app and works offline.</span>
          </div>
        </div>
        <div className="install-actions">
          <Button size="sm" kind="plain" onClick={dismiss}>
            Not Now
          </Button>
          <Button size="sm" onClick={start}>
            Add
          </Button>
        </div>
      </Group>
      {ui}
    </>
  );
}

function InstallSheet({ mode, onClose }: { mode: InstallMode; onClose: () => void }) {
  const steps =
    mode === 'ios'
      ? [
          { icon: 'share' as const, title: 'Tap the Share button', sub: 'In Safari it is at the bottom of the screen (on iPad, at the top).' },
          { icon: 'plus' as const, title: 'Choose “Add to Home Screen”', sub: 'Scroll down the list if you do not see it.' },
          { icon: 'check' as const, title: 'Tap “Add”', sub: 'Firstheld now opens from your Home Screen.' },
        ]
      : [
          { icon: 'plus' as const, title: 'Open your browser’s menu', sub: 'Usually ⋮ or ··· next to the address bar.' },
          { icon: 'check' as const, title: 'Choose “Install app” or “Add to Home Screen”', sub: 'The wording depends on the browser.' },
        ];
  return (
    <Sheet title="Add to Home Screen" onClose={onClose}>
      <div className="sheet-hero">
        <AppMark size="lg" />
      </div>
      <Group
        footer={
          mode === 'ios'
            ? 'On iPhone and iPad, the Home Screen app keeps its own storage. If you already use Firstheld in Safari, open the app and unlock it with your passkey or Recovery Key.'
            : undefined
        }
      >
        {steps.map((s) => (
          <Row key={s.title} icon={s.icon} title={s.title} subtitle={s.sub} />
        ))}
      </Group>
      <Button size="lg" block onClick={onClose}>
        Done
      </Button>
    </Sheet>
  );
}
