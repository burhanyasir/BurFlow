// Team4 2026-12-27 05:53 PKT — bidi isolation for Arabic/RTL prose
// surfaces left after fe0453 (which isolated path/journey labels).
// Business/visitor-supplied prose — scan-card business name +
// description, product/service chips, sample questions; lead /
// conversation / visitor names; last-message previews; ticket
// subjects; tenant names — rendered as plain text inside LTR chrome,
// so neutrals around an Arabic run (the " · " before channel/score/
// plan, quotes around a sample question, the space between name and
// description) join the RTL level and mixed Arabic+Latin/number
// strings visually reorder. Fix pattern follows fe0453: prose gets
// a plain first-strong <bdi> (never forced LTR), block previews get
// dir="auto", page-path chips reuse per-segment isolation. Message
// bodies already carry dir="auto" and must not be double-wrapped.
// Source evidence only, no visual claim — VM visual at ship gate
// still owed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8');
const count = (src: string, re: RegExp) => (src.match(re) || []).length;

test('scan-card: business name and description are separate bdi isolates', () => {
  const src = read('src/components/landing/scan-card.tsx');
  assert.match(src, /<bdi>\{details\.name\}<\/bdi>/, 'business name isolated');
  assert.match(src, /<bdi>\{details\.description\}<\/bdi>/, 'description isolated');
  assert.doesNotMatch(src, />\{details\.name\}<\/span>/, 'raw name remains');
  assert.doesNotMatch(src, />\{details\.description\}<\/span>/, 'raw description remains');
});

test('scan-card: product/service chips bdi, page chips per-segment path isolation', () => {
  const src = read('src/components/landing/scan-card.tsx');
  // Chips component: prose items in <bdi>, path items segmented.
  assert.match(src, /pathItems/, 'Chips takes a pathItems flag for page paths');
  assert.match(src, /pathLabelSegments\(item\)/, 'page chip segmented like dashboard paths');
  assert.match(src, /<bdi>\{item\}<\/bdi>/, 'prose chip isolated');
  assert.doesNotMatch(src, /title=\{item\}>\s*\{item\}/, 'raw chip text remains');
  assert.match(src, /<Chips title="Pages read in this preview"[^>]*pathItems/, 'pages chips are paths');
  assert.doesNotMatch(src, /<Chips title="(Products|Services) found"[^>]*pathItems/, 'product/service prose not forced LTR');
});

test('scan-card: sample questions isolated inside the quotes, gaps dir=auto', () => {
  const src = read('src/components/landing/scan-card.tsx');
  assert.match(src, /“<bdi>\{q\}<\/bdi>”/, 'sample question isolated, quotes outside');
  assert.doesNotMatch(src, /<span>“\{q\}”<\/span>/, 'raw quoted question remains');
  assert.match(src, /<li key=\{i\} dir="auto">\{g\}<\/li>/, 'gap line first-strong direction');
});

test('lead surfaces: lead/company name isolated on mobile + desktop, option dir=auto', () => {
  const src = read('src/pages/admin/leads/LeadInboxPage.tsx');
  assert.equal(
    count(src, /<bdi>\{lead\.name \|\| lead\.company \|\| 'Unnamed lead'\}<\/bdi>/g),
    2,
    'both lead name links isolated',
  );
  assert.doesNotMatch(src, /^\s*\{lead\.name \|\| lead\.company \|\| 'Unnamed lead'\}$/m, 'raw lead name remains');
  assert.match(src, /<option key=\{l\.leadId\} value=\{l\.leadId\} dir="auto">/, 'lead option first-strong');
});

test('follow-up queue: lead name isolated', () => {
  const src = read('src/pages/admin/followups/FollowUpQueuePage.tsx');
  assert.match(src, /<bdi>\{name\}<\/bdi>/, 'follow-up name isolated');
});

test('conversation list: last-message preview dir=auto (truncate follows direction)', () => {
  const src = read('src/pages/admin/conversations/ConversationDashboard.tsx');
  assert.match(src, /<p dir="auto" className="truncate text-sm font-medium text-foreground">\{conv\.lastMessage \|\| '—'\}<\/p>/);
  assert.doesNotMatch(src, /<p className="truncate text-sm font-medium text-foreground">\{conv\.lastMessage/);
});

test('agent inbox: visitor name isolated in list + header, preview dir=auto, body not double-wrapped', () => {
  const src = read('src/pages/admin/agent/AgentInboxPage.tsx');
  assert.equal(count(src, /<bdi>\{displayName\((session|selected)\)\}<\/bdi>/g), 2, 'list + header names isolated');
  assert.match(src, /<p dir="auto" className="mt-1\.5 text-xs text-muted-foreground truncate">\{session\.lastMessage\}<\/p>/);
  // Message body already dir=auto — exactly one, no bdi around content.
  assert.equal(count(src, /dir="auto" className="whitespace-pre-wrap break-words">\{m\.content\}/g), 1);
  assert.doesNotMatch(src, /<bdi>\{m\.content\}/, 'message body double-wrapped');
});

test('owner inbox: ticket subject + tenant name + last message isolated, bodies untouched', () => {
  const src = read('src/pages/admin/owner/OwnerInbox.tsx');
  assert.match(src, /<p dir="auto" className="text-xs text-muted-foreground mt-0\.5 truncate">\{t\.subject\}<\/p>/);
  assert.match(src, /<h3 dir="auto" className="break-words text-base font-bold">\{selectedTicket\.subject\}<\/h3>/);
  assert.match(src, /<span dir="auto" className="text-sm font-medium min-w-0 flex-1 truncate">\{c\.tenant_name \|\| 'Visitor chat'\}<\/span>/);
  assert.match(src, /<h3 dir="auto" className="break-words text-base font-bold">\{selectedConv\.tenant_name \|\| 'Visitor chat'\}<\/h3>/);
  assert.match(src, /<p dir="auto" className="text-xs text-muted-foreground mt-0\.5 truncate">\{c\.last_message \|\| 'No messages yet'\}<\/p>/);
  assert.equal(count(src, /<p dir="auto" className="text-sm whitespace-pre-wrap">\{m\.content\}<\/p>/g), 2, 'bodies keep single dir=auto');
  assert.doesNotMatch(src, /<bdi>\{m\.content\}/, 'message body double-wrapped');
});

test('autopilot: visitor/lead name isolated before channel/score neutrals, preview + draft dir=auto', () => {
  const src = read('src/pages/admin/autopilot/AutopilotHubPage.tsx');
  assert.match(src, /<bdi>\{row\.visitorName \|\| row\.visitorEmail \|\| 'Visitor'\}<\/bdi> · \{row\.channel\}/);
  assert.match(src, /<bdi>\{item\.name \|\| item\.email \|\| 'Lead'\}<\/bdi> · \{item\.channel\} · score \{item\.leadScore\}/);
  assert.match(src, /<span dir="auto" className="mt-1 block truncate text-xs text-muted-foreground">\{row\.preview\}<\/span>/);
  assert.match(src, /<p dir="auto" className="mt-1 whitespace-pre-line text-sm text-muted-foreground">\{item\.draft\}<\/p>/);
});

test('owner business names: usage row + signup name/company isolated before plan neutrals', () => {
  const powers = read('src/pages/admin/owner/OwnerPowers.tsx');
  assert.match(powers, /<p className="font-semibold"><bdi>\{item\.name\}<\/bdi> · \{item\.plan\} plan<\/p>/);
  const signup = read('src/pages/admin/owner/SignupDashboard.tsx');
  assert.match(signup, /<h3 className="break-words font-semibold text-foreground"><bdi>\{item\.name \|\| '—'\}<\/bdi><\/h3>/);
  assert.match(signup, /<span className="font-medium text-foreground"><bdi>\{item\.name \|\| '—'\}<\/bdi><\/span>/);
  assert.match(signup, /\{item\.company && <span className="text-foreground"><bdi>\{item\.company\}<\/bdi><\/span>\}/);
});

test('conversation detail: note body + intel reasons dir=auto, turn body not double-wrapped', () => {
  const src = read('src/pages/admin/conversations/ConversationDetailPage.tsx');
  assert.match(src, /<p dir="auto" className="whitespace-pre-wrap text-sm text-foreground">\{n\.message\}<\/p>/);
  assert.match(src, /<dd dir="auto" className="mt-0\.5 text-xs text-muted-foreground">\{data\.buyingIntentReason/);
  assert.match(src, /<dd dir="auto" className="mt-1 text-xs text-muted-foreground">\{intel\.conversationIntelligence\.personaReason\}<\/dd>/);
  assert.equal(count(src, /<p dir="auto" className="whitespace-pre-wrap break-words">\{turn\.content\}<\/p>/g), 1);
  assert.doesNotMatch(src, /<bdi>\{turn\.content\}/, 'turn body double-wrapped');
});
