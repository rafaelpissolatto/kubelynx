import {
  EDGE_LABEL_MODES,
  LOW_TRAFFIC_CUTOFFS,
  TRAFFIC_ANIMATIONS,
  type DisplayOptions,
  type EdgeLabelMode,
  type LowTrafficCutoff,
  type TrafficAnimation,
} from '../lib/displayOptions'
import { ANIMATE_AGAIN_AT_FLOWS, ANIMATE_UP_TO_FLOWS } from '../lib/largeGraph'
import { HeaderMenu, HeaderMenuSection } from './HeaderMenu'

interface DisplayMenuProps {
  options: DisplayOptions
  // Flows on the canvas, and what 'Auto' traffic animation makes of them.
  drawnFlows: number
  autoAnimation: boolean
  onChange: (options: DisplayOptions) => void
}

const EDGE_LABEL_LABELS: Record<EdgeLabelMode, string> = {
  none: 'None',
  rate: 'Rate',
  port: 'Port',
}

const ANIMATION_LABELS: Record<TrafficAnimation, string> = { auto: 'Auto', on: 'On', off: 'Off' }

const CUTOFF_LABELS: Record<LowTrafficCutoff, string> = {
  0: 'Off',
  25: '25%',
  50: '50%',
  75: '75%',
}

interface ChoiceProps<T> {
  label: string
  choices: readonly T[]
  selected: T
  text: (choice: T) => string
  onChange: (choice: T) => void
}

// The same segmented control the bar and Settings use (aria-pressed chips in
// one bordered track), generic over the choice type.
export function Choice<T extends string | number | boolean>({ label, choices, selected, text, onChange }: ChoiceProps<T>) {
  return (
    <div className="display-choice" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button
          key={String(choice)}
          type="button"
          className="display-choice__chip"
          aria-pressed={choice === selected}
          onClick={() => onChange(choice)}
        >
          {text(choice)}
        </button>
      ))}
    </div>
  )
}

const ON_OFF = [true, false] as const
const onOffText = (on: boolean) => (on ? 'On' : 'Off')
const showHideText = (show: boolean) => (show ? 'Show' : 'Hide')

// How the graph is drawn (issue #76): edge labels, traffic animation,
// low-traffic edges, namespace bands, the minimap (#81), the plaintext
// edge highlight (#90) and the problems view. Built on HeaderMenu exactly like SettingsMenu;
// App.tsx persists every change.
//
// Like every other option here, "Highlight plaintext edges" is always
// shown, whatever the current graph holds (the low-traffic cutoff doesn't
// hide itself on a tiny graph either): the menu is a stable set of
// preferences that persist across source switches, and the hint says it
// only affects Istio flows.
export function DisplayMenu({ options, drawnFlows, autoAnimation, onChange }: DisplayMenuProps) {
  const set = <K extends keyof DisplayOptions>(key: K, value: DisplayOptions[K]) =>
    onChange({ ...options, [key]: value })

  return (
    <HeaderMenu label="Display">
      <HeaderMenuSection title="Edge labels" hint="Shown on the hovered or selected flow.">
        <Choice
          label="Edge labels"
          choices={EDGE_LABEL_MODES}
          selected={options.edgeLabels}
          text={(mode) => EDGE_LABEL_LABELS[mode]}
          onChange={(mode) => set('edgeLabels', mode)}
        />
      </HeaderMenuSection>
      <HeaderMenuSection
        title="Traffic animation"
        hint={
          `Auto turns it off above ${ANIMATE_UP_TO_FLOWS} flows, where it slows the page, and back on at ${ANIMATE_AGAIN_AT_FLOWS}.` +
          (options.trafficAnimation === 'auto' ? ` ${drawnFlows} drawn now: ${autoAnimation ? 'on' : 'off'}.` : '')
        }
      >
        <Choice
          label="Traffic animation"
          choices={TRAFFIC_ANIMATIONS}
          selected={options.trafficAnimation}
          text={(choice) => ANIMATION_LABELS[choice]}
          onChange={(choice) => set('trafficAnimation', choice)}
        />
      </HeaderMenuSection>
      <HeaderMenuSection
        title="Hide low-traffic flows"
        hint="Hides the lowest-rate share, ranked separately for bytes and requests. Workloads stay."
      >
        <Choice
          label="Hide low-traffic flows"
          choices={LOW_TRAFFIC_CUTOFFS}
          selected={options.lowTrafficCutoff}
          text={(cutoff) => CUTOFF_LABELS[cutoff]}
          onChange={(cutoff) => set('lowTrafficCutoff', cutoff)}
        />
      </HeaderMenuSection>
      <HeaderMenuSection title="Namespace bands">
        <Choice
          label="Namespace bands"
          choices={ON_OFF}
          selected={options.namespaceBands}
          text={showHideText}
          onChange={(show) => set('namespaceBands', show)}
        />
      </HeaderMenuSection>
      <HeaderMenuSection title="Minimap">
        <Choice
          label="Minimap"
          choices={ON_OFF}
          selected={options.minimap}
          text={showHideText}
          onChange={(show) => set('minimap', show)}
        />
      </HeaderMenuSection>
      <HeaderMenuSection
        title="Highlight plaintext edges"
        hint="Istio only: dashed for plaintext, dash-dot for mixed. The mTLS lock stays either way."
      >
        <Choice
          label="Highlight plaintext edges"
          choices={ON_OFF}
          selected={options.highlightPlaintext}
          text={onOffText}
          onChange={(on) => set('highlightPlaintext', on)}
        />
      </HeaderMenuSection>
      <HeaderMenuSection
        title="Show only problems"
        hint="Dims everything but erroring and plaintext flows and their workloads. Press P to toggle."
      >
        <Choice
          label="Show only problems"
          choices={ON_OFF}
          selected={options.problemsOnly}
          text={onOffText}
          onChange={(on) => set('problemsOnly', on)}
        />
      </HeaderMenuSection>
    </HeaderMenu>
  )
}
