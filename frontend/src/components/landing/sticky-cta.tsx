import { useEffect, useState } from 'react';
import { track } from '../../lib/analytics';

export function StickyCta() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > 720);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div        className={`fixed inset-x-0 bottom-0 z-50 border-t border-hairline bg-background/90 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md transition-transform duration-300 md:hidden ${
        show ? 'translate-y-0' : 'translate-y-full'
      }`}
    >
      <div className="flex items-center gap-3">
        <p className="hidden min-w-0 flex-1 text-xs min-[400px]:block leading-tight text-muted-foreground">
          Free scan · one snippet to install
          <span className="block font-semibold text-foreground">No card required</span>
        </p>
        <a
          href="#scan"
          onClick={() => track('cta_click', { label: 'Scan my website', location: 'sticky_mobile' })}
          className="inline-flex h-11 flex-1 shrink-0 justify-center min-[400px]:flex-none items-center rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground shadow-glow"
        >
          Scan my website
        </a>
      </div>
    </div>
  );
}