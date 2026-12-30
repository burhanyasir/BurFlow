import { motion } from 'framer-motion';

interface CookieEntry {
  name: string;
  provider: string;
  purpose: string;
  duration: string;
  type: 'Essential' | 'Analytics' | 'Functional' | 'Third-Party';
}

// BurFlow sets no cookies of its own. Sign-in state and preferences live
// in browser local storage; the only cookies a visitor may meet are set
// by Whop on Whop's own checkout pages.
const COOKIE_LIST: CookieEntry[] = [
  { name: 'owner_token (local storage)', provider: 'BurFlow', purpose: 'Keeps you signed in to the dashboard', duration: 'Until sign-out or expiry', type: 'Essential' },
  { name: 'ce-theme (local storage)', provider: 'BurFlow', purpose: 'Remembers light/dark theme preference', duration: 'Until cleared', type: 'Functional' },
  { name: 'Widget session (local storage)', provider: 'BurFlow', purpose: 'Lets a visitor conversation continue across page loads on a customer site', duration: 'Until cleared or expired', type: 'Functional' },
  { name: 'whop_*', provider: 'Whop', purpose: 'Payment processing and fraud prevention, on Whop checkout pages only', duration: 'Set by Whop', type: 'Third-Party' },
];

const sections = [
  {
    title: 'Cookies BurFlow Sets',
    body: 'None. BurFlow does not set authentication, analytics, advertising, or tracking cookies, and we do not use Google Analytics. When analytics is configured on this site it is cookieless: nothing is stored on your device, there is no autocapture or session recording, and Do Not Track / Global Privacy Control signals are honoured.',
  },
  {
    title: 'Browser Local Storage',
    body: 'Instead of cookies, the dashboard stores your sign-in token (owner_token) and theme preference (ce-theme) in your browser\'s local storage. On customer websites, the BurFlow widget stores a visitor session identifier in local storage so a conversation can continue when the visitor moves between pages. Local storage stays on your device until it expires or you clear it; it is not sent with every request the way cookies are.',
  },
  {
    title: 'Third-Party Cookies',
    body: 'When you check out, you are on Whop\'s pages, and Whop may set its own cookies for payment processing and fraud prevention under its own policies. No other third party sets cookies through BurFlow pages.',
  },
  {
    title: 'How to Control Storage',
    body: 'You can clear local storage and cookies in your browser settings (site data / privacy section). Clearing BurFlow site data signs you out of the dashboard and resets your theme; clearing storage on a customer site starts a fresh widget conversation.',
  },
  {
    title: 'Updates to This Policy',
    body: 'We may update this policy to reflect changes in the service. Changes will be posted on this page with an updated date.',
  },
];

const typeColors: Record<string, string> = {
  'Essential': '#1F9D6B',
  'Analytics': '#C94F72',
  'Functional': '#8A1538',
  'Third-Party': '#A1A1AA',
};

export default function CookiesPage() {
  return (
    <div className="min-h-screen" style={{ background: '#08080A' }}>
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 pt-24 pb-24">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="mb-12"
        >
          <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white leading-tight">
            Cookie Policy
          </h1>
          <p className="mt-4 text-base sm:text-lg text-white/70 max-w-2xl leading-relaxed">
            BurFlow sets no cookies of its own — here is the browser storage it actually uses.
          </p>
          <p className="mt-2 text-sm text-white/50">Last updated: December 14, 2026</p>
        </motion.div>

        {/* Cookie table */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="mb-10 overflow-x-auto"
        >
          <div
            className="rounded-xl overflow-hidden"
            style={{
              background: 'rgba(18,18,24,0.65)',
              backdropFilter: 'blur(28px)',
              WebkitBackdropFilter: 'blur(28px)',
              border: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            <table className="w-full text-sm">
              <thead>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                  <th className="text-left p-4 text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Storage item</th>
                  <th className="text-left p-4 text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Provider</th>
                  <th className="text-left p-4 text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Purpose</th>
                  <th className="text-left p-4 text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Duration</th>
                  <th className="text-left p-4 text-xs font-semibold uppercase tracking-widest" style={{ color: '#6B6B76' }}>Type</th>
                </tr>
              </thead>
              <tbody>
                {COOKIE_LIST.map((cookie, i) => (
                  <tr
                    key={cookie.name}
                    style={{ borderBottom: i < COOKIE_LIST.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}
                    className="hover:bg-white/[0.02] transition-colors"
                  >
                    <td className="p-4 text-white font-medium">{cookie.name}</td>
                    <td className="p-4 text-white/70">{cookie.provider}</td>
                    <td className="p-4 text-white/70">{cookie.purpose}</td>
                    <td className="p-4 text-white/70">{cookie.duration}</td>
                    <td className="p-4">
                      <span
                        className="inline-flex px-2 py-0.5 rounded text-xs font-semibold"
                        style={{
                          background: `${typeColors[cookie.type]}20`,
                          color: typeColors[cookie.type],
                        }}
                      >
                        {cookie.type}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </motion.div>

        {/* Content sections */}
        <div className="space-y-5">
          {sections.map((s, i) => (
            <motion.div
              key={s.title}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, delay: 0.2 + i * 0.06 }}
            >
              <div
                className="p-6 md:p-8 rounded-xl"
                style={{
                  background: 'rgba(18,18,24,0.65)',
                  backdropFilter: 'blur(28px)',
                  WebkitBackdropFilter: 'blur(28px)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), 0 24px 64px rgba(0,0,0,0.6)',
                }}
              >
                <h3 className="text-lg font-bold text-white mb-3">{s.title}</h3>
                <p className="text-sm text-white/70 leading-relaxed">{s.body}</p>
              </div>
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}