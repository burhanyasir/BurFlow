import { useState, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../utils/cn';

export interface Tab {
  id: string;
  label: string;
  content: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  tabs: Tab[];
  defaultTab?: string;
  onChange?: (tabId: string) => void;
  className?: string;
}

export function Tabs({ tabs, defaultTab, onChange, className }: TabsProps) {
  const [activeTab, setActiveTab] = useState(defaultTab || tabs[0]?.id);
  const id = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleTabClick = (tabId: string) => {
    setActiveTab(tabId);
    onChange?.(tabId);
  };

  // APG tabs pattern: one tab stop (roving tabindex), Left/Right move
  // between enabled tabs with automatic activation, Home/End jump.
  const handleTabKeyDown = (e: KeyboardEvent, index: number) => {
    const enabled = tabs.map((t, i) => (t.disabled ? -1 : i)).filter(i => i >= 0);
    if (!enabled.length) return;
    let next: number | undefined;
    if (e.key === 'ArrowRight') next = enabled[(enabled.indexOf(index) + 1) % enabled.length];
    else if (e.key === 'ArrowLeft') next = enabled[(enabled.indexOf(index) - 1 + enabled.length) % enabled.length];
    else if (e.key === 'Home') next = enabled[0];
    else if (e.key === 'End') next = enabled[enabled.length - 1];
    if (next === undefined) return;
    e.preventDefault();
    handleTabClick(tabs[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className={className}>
      <div role="tablist" aria-orientation="horizontal" className="flex border-b border-[var(--color-neutral-200)] gap-0">
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            role="tab"
            id={`${id}-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`${id}-panel-${tab.id}`}
            ref={el => { tabRefs.current[index] = el; }}
            tabIndex={activeTab === tab.id ? 0 : -1}
            onKeyDown={e => handleTabKeyDown(e, index)}
            disabled={tab.disabled}
            onClick={() => handleTabClick(tab.id)}
            className={cn(
              'px-4 py-2.5 text-sm font-medium transition-colors relative',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-600)] focus-visible:ring-inset',
              'disabled:opacity-50 disabled:cursor-not-allowed',
              activeTab === tab.id ? 'text-[var(--color-accent-600)]' : 'text-[var(--color-neutral-500)] hover:text-[var(--color-neutral-900)]'
            )}
          >
            {tab.label}
            {activeTab === tab.id && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[var(--color-accent-600)]" />}
          </button>
        ))}
      </div>
      {tabs.map(tab => (
        <div key={tab.id} role="tabpanel" id={`${id}-panel-${tab.id}`} aria-labelledby={`${id}-tab-${tab.id}`} className={cn('pt-4', activeTab !== tab.id && 'hidden')}>
          {tab.content}
        </div>
      ))}
    </div>
  );
}
