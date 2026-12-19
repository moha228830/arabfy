// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';
const OPERATION_STATE = { submitted: 'قيد التنفيذ', unknown: 'النتيجة قيد التحقق', succeeded: 'تم التحقق من التنفيذ', failed: 'لم يُنفّذ التغيير' };
const TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'CAA', 'SRV'];
const SERVER_STATE = { running: 'يعمل', stopped: 'متوقف', pending: 'قيد التجهيز', failed: 'يحتاج متابعة', unknown: 'غير معروفة' };
const DETAIL_LABEL = { flags: 'أعلام CAA', tag: 'وسم CAA', value: 'قيمة CAA', priority: 'الأولوية', weight: 'الوزن', port: 'المنفذ', target: 'الوجهة' };
function node(tag, text, className) {
  const value = document.createElement(tag); if (text !== undefined) value.textContent = text;
  if (className) value.className = className; return value;
}
function button(text, action, disabled = false) {
  const value = node('button', text, 'bordered'); value.type = 'button'; value.disabled = disabled; value.onclick = action; return value;
}
/** @param {HTMLElement} form @param {string} label @param {string | number} [value] @param {string} [type] */
function field(form, label, value = '', type = 'text') {
  const wrap = node('label', undefined, 'resource-field'); wrap.append(node('span', label));
  const input = node('input'); input.type = type; input.value = String(value); input.required = true;
  if (type === 'password') input.autocomplete = 'current-password';
  wrap.append(input); form.append(wrap); return input;
}
function password(form) { return field(form, 'كلمة مرور حسابك لتأكيد هذا الإجراء', '', 'password'); }
function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type })); const anchor = node('a'); anchor.href = url; anchor.download = name;
  anchor.click(); setTimeout(() => { URL.revokeObjectURL(url); }, 1000);
}
function bytes(value) {
  const unit = value >= 1024 ** 3 ? 3 : value >= 1024 ** 2 ? 2 : value >= 1024 ? 1 : 0;
  return `${(value / 1024 ** unit).toFixed(unit === 0 ? 0 : 2)} ${['B', 'KiB', 'MiB', 'GiB'][unit]}`;
}

export function createResourceCenter(options) {
  let selected; let data; let viewError; let draft; let busy = false; let generation = 0; let readSerial = 0; let timer; let installation;
  const changed = () => options.redraw();
  function close() {
    generation += 1; clearInterval(timer); timer = undefined;
    selected = undefined; data = undefined; draft = undefined; installation = undefined; viewError = undefined; busy = false;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { installation = undefined; if (selected) changed(); }
  });
  function path() { return `/api/${selected.kind}/${encodeURIComponent(selected.id)}`; }
  async function refresh() {
    const ticket = generation; const read = ++readSerial; const endpoint = path();
    try {
      const answer = await options.api(`${endpoint}/${selected.kind === 'domains' ? 'records' : 'management'}`);
      if (ticket !== generation || read !== readSerial) return;
      data = answer; viewError = undefined;
      if (draft?.operationId && (data.activity ?? []).some((row) => row.id === draft.operationId && (row.state === 'succeeded' || row.state === 'failed'))) draft = undefined;
    } catch (error) { if (ticket !== generation || read !== readSerial) return; viewError = error.message ?? 'تعذّر قراءة حالة المورد'; }
    changed();
  }
  async function open(kind, id, label) {
    close(); selected = { kind, id, label }; const ticket = generation; changed(); await refresh();
    if (ticket !== generation) return;
    if (selected?.kind === 'servers') timer = setInterval(() => {
      if (!document.hidden && !busy && !draft && !installation && options.visible()) void refresh();
    }, 15_000);
  }
  function pending() { return (data?.activity ?? []).some((row) => row.state === 'submitted' || row.state === 'unknown'); }
  async function mutate(suffix, method, body) {
    if (busy) return undefined;
    busy = true; const ticket = generation; changed();
    try {
      const answer = await options.api(`${path()}/${suffix}`, { method, body });
      if (ticket !== generation) return undefined;
      options.toast(answer.operation?.state === 'unknown' || answer.operation?.state === 'submitted'
        ? 'نتيجة التغيير قيد التحقق؛ لا تُعد الإرسال.' : answer.operation?.state === 'failed' ? 'لم يُنفّذ التغيير؛ حدّث البيانات وراجع الطلب.' : 'تم الإجراء.');
      draft = undefined;
      await refresh(); return answer;
    } catch (error) {
      if (ticket === generation) { options.toast(error.message ?? 'تعذّر تأكيد النتيجة؛ حدّث البيانات قبل إعادة المحاولة.'); await refresh(); }
      return undefined;
    } finally { if (ticket === generation) { busy = false; changed(); } }
  }
  function activity(root) {
    const list = node('section', undefined, 'resource-activity'); list.append(node('h4', 'سجل التغييرات'));
    for (const row of data.activity ?? []) {
      const item = node('div', undefined, 'resource-line');
      item.append(node('span', `${OPERATION_STATE[row.state]} · ${new Date(row.createdAt).toLocaleString(UI_LOCALE)}`));
      if (row.state === 'unknown' || row.state === 'submitted') item.append(button('تحقق من النتيجة', () => void mutate(`operations/${encodeURIComponent(row.id)}`, 'POST', {}), busy));
      list.append(item);
    }
    if ((data.activity ?? []).length === 0) list.append(node('p', 'لا تغييرات مسجلة بعد.'));
    root.append(list);
  }
  function dns(root) {
    root.append(node('p', 'سجلات الموقع والشهادة محمية. التغييرات الأخرى قد تؤثر في البريد أو الخدمات المرتبطة بالدومين.'));
    root.append(button('أضف سجلًا', () => { draft = { kind: 'dns', operationId: crypto.randomUUID(), record: { type: 'A', name: '@', content: '', ttl: 300, proxied: false } }; changed(); }, busy || pending()));
    const table = node('div', undefined, 'resource-records');
    (data.records ?? []).forEach((record) => {
      const row = node('div', undefined, 'resource-record');
      row.append(node('strong', `${record.type} · ${record.name}`), node('code', record.data ? JSON.stringify(record.data) : record.content),
        node('small', `TTL: ${String(record.ttl)}${record.proxied ? ' · عبر الوكالة' : ''}`));
      const locked = record.protected === true || record.editable !== true;
      if (locked) row.append(node('span', record.protected ? 'تديره المنصّة' : 'للقراءة فقط'));
      else {
        row.append(button('تعديل', () => { draft = { kind: 'dns', operationId: crypto.randomUUID(), record: { ...record } }; changed(); }, busy || pending()));
        row.append(button('حذف', () => { draft = { kind: 'delete', operationId: crypto.randomUUID(), record }; changed(); }, busy || pending()));
      }
      table.append(row);
    });
    root.append(table); if (draft) root.append(dnsForm());
  }
  function dnsForm() {
    const form = node('form', undefined, 'srv-panel resource-form'); const record = draft.record;
    const deleting = draft.kind === 'delete';
    form.append(node('h4', deleting ? `حذف ${record.type} · ${record.name}` : record.id ? 'تعديل سجل DNS' : 'سجل DNS جديد'));
    let type; let name; let content; let ttl; let proxied; let priority; const details = {};
    if (!deleting) {
      const label = node('label', 'نوع السجل', 'resource-field'); type = node('select');
      for (const value of TYPES) { const option = node('option', value); option.value = value; type.append(option); }
      type.value = record.type; label.append(type); form.append(label);
      type.onchange = () => { draft.record = { ...draft.record, type: type.value, data: undefined }; changed(); };
      name = field(form, 'اسم السجل (@ للدومين الأساسي)', record.name);
      name.oninput = () => { draft.record.name = name.value; };
      ttl = field(form, 'مدة التخزين TTL (١ للتلقائي أو ٦٠–٨٦٤٠٠)', record.ttl, 'number');
      ttl.oninput = () => { draft.record.ttl = Number(ttl.value); };
      if (record.type === 'CAA' || record.type === 'SRV') {
        const keys = record.type === 'CAA' ? ['flags', 'tag', 'value'] : ['priority', 'weight', 'port', 'target'];
        for (const key of keys) details[key] = field(form, DETAIL_LABEL[key], record.data?.[key] ?? (['flags', 'priority', 'weight'].includes(key) ? 0 : ''), ['flags', 'priority', 'weight', 'port'].includes(key) ? 'number' : 'text');
      } else {
        content = field(form, 'المحتوى أو الوجهة', record.content);
        content.oninput = () => { draft.record.content = content.value; };
        if (record.type === 'MX') priority = field(form, 'الأولوية', record.priority ?? 10, 'number');
      }
      if (['A', 'AAAA', 'CNAME'].includes(record.type)) {
        const label = node('label', 'تفعيل الوكالة', 'resource-field'); proxied = node('input'); proxied.type = 'checkbox'; proxied.checked = record.proxied; label.append(proxied); form.append(label);
      }
    } else form.append(node('p', 'الحذف قد يقطع الخدمة المرتبطة بهذا السجل. تأكد من الاسم قبل المتابعة.'));
    const secret = password(form); const submit = node('button', deleting ? 'أكد الحذف' : 'احفظ التغيير', 'primary'); submit.type = 'submit'; submit.disabled = busy || pending();
    form.append(button('تراجع', () => { draft = undefined; changed(); }, busy), submit);
    form.onsubmit = async (event) => {
      event.preventDefault(); if (busy) return;
      const body = { operationId: draft.operationId, version: data.version, password: secret.value };
      if (!deleting) body.record = { type: type.value, name: name.value, content: content?.value ?? '', ttl: Number(ttl.value), proxied: proxied?.checked ?? false,
        priority: priority ? Number(priority.value) : undefined, data: Object.keys(details).length > 0 ? Object.fromEntries(Object.entries(details).map(([key, input]) => [key, input.type === 'number' ? Number(input.value) : input.value])) : undefined };
      if (body.record) draft.record = { ...body.record, id: record.id };
      secret.value = ''; submit.disabled = true;
      await mutate(`records${record.id ? `/${encodeURIComponent(record.id)}` : ''}`, deleting ? 'DELETE' : record.id ? 'PUT' : 'POST', body);
    };
    if (busy) for (const input of form.querySelectorAll('input, select')) input.disabled = true;
    return form;
  }
  function metrics(root) {
    const section = node('section', undefined, 'resource-metrics'); const monitor = data.monitoring;
    section.append(node('h4', 'استهلاك الموارد'), node('p', monitor.state === 'managed' ? 'مراقبة هذا الخادم تديرها المنصّة' : monitor.state === 'live' ? 'قراءات حديثة من وكيل السيرفر' : monitor.state === 'stale' ? 'توقفت القراءات؛ الأرقام التالية قديمة' : monitor.state === 'waiting' ? 'بانتظار أول قراءة من الوكيل' : 'المراقبة غير مفعّلة'));
    if (monitor.receivedAt) section.append(node('small', `آخر وصول: ${new Date(monitor.receivedAt).toLocaleString(UI_LOCALE)}`));
    if (monitor.expiresAt) section.append(node('small', `ينتهي مفتاح الوكيل: ${new Date(monitor.expiresAt).toLocaleDateString(UI_LOCALE)}`));
    if (monitor.sample) {
      const sample = monitor.sample;
      for (const [label, value, percent] of [
        ['المعالج', `${sample.cpuPercent.toFixed(1)}%`, sample.cpuPercent],
        ['الذاكرة', `${bytes(sample.memoryUsed)} / ${bytes(sample.memoryTotal)}`, sample.memoryUsed / sample.memoryTotal * 100],
        ['القرص', `${bytes(sample.diskUsed)} / ${bytes(sample.diskTotal)}`, sample.diskUsed / sample.diskTotal * 100],
      ]) {
        const card = node('div', undefined, 'resource-metric'); const bar = node('progress'); bar.max = 100; bar.value = percent; bar.setAttribute('aria-label', label);
        card.append(node('strong', label), node('span', value), bar); section.append(card);
      }
      section.append(node('p', `الشبكة منذ تشغيل السيرفر: استقبال ${bytes(sample.networkReceived)} · إرسال ${bytes(sample.networkSent)}`));
    }
    if (!data.managed) {
      section.append(button(monitor.state === 'disabled' ? 'إعداد المراقبة' : 'تجديد مفتاح المراقبة', () => { draft = { kind: 'monitor' }; changed(); }, busy));
      if (monitor.state !== 'disabled') section.append(button('إلغاء مفتاح الوكيل', () => { draft = { kind: 'revoke' }; changed(); }, busy));
    }
    if (installation) {
      section.append(node('p', 'يتطلب التثبيت Linux مع systemd وNode.js 22 أو أحدث في مسار عام. شغّل الملف بصلاحية sudo على سيرفرك، ثم احذفه من الجهازين.'));
      section.append(node('p', 'المفتاح معروض في ملف التثبيت مرة واحدة. احتفظ به على السيرفر فقط. ينتهي بعد ٩٠ يومًا، والتجديد يلغي المفتاح السابق.'));
      section.append(button('حمّل ملف التثبيت', () => { download('install-nobel-monitor.sh', installation); }));
      section.append(node('code', 'sudo bash install-nobel-monitor.sh'));
      section.append(button('أغلقت وحفظت الملف', () => { installation = undefined; changed(); }));
    }
    if (draft?.kind === 'monitor' || draft?.kind === 'revoke') {
      const form = node('form', undefined, 'srv-panel'); const revoke = draft.kind === 'revoke';
      form.append(node('p', revoke ? 'يتوقف استقبال قراءات الوكيل الحالي؛ لا يتأثر السيرفر أو المواقع.' : 'نصدر مفتاحًا محدودًا لإرسال الأرقام فقط، ثم تثبّت الوكيل على سيرفرك. لا تمنحه إدارة السيرفر أو حسابك. التجديد يلغي المفتاح السابق ويتطلب تحديث الوكيل.'));
      const secret = password(form); const submit = node('button', revoke ? 'ألغي المفتاح' : 'جهّز التثبيت', 'primary'); submit.type = 'submit'; submit.disabled = busy;
      form.append(button('تراجع', () => { draft = undefined; changed(); }, busy), submit);
      form.onsubmit = async (event) => {
        event.preventDefault(); const value = secret.value; secret.value = ''; submit.disabled = true;
        const ticket = generation; const id = selected.id;
        const answer = await mutate('monitoring', revoke ? 'DELETE' : 'POST', { password: value });
        if (answer?.token && ticket === generation) {
          try { const text = await installer(id, answer.token); if (ticket === generation && !document.hidden) { installation = text; changed(); } }
          catch { if (ticket === generation) options.toast('تعذّر تجهيز الملف؛ جدّد المفتاح وأعد المحاولة.'); }
        }
      };
      section.append(form);
    }
    root.append(section);
  }
  function removeRule(index) { return () => { draft.rules.splice(index, 1); changed(); }; }
  function firewall(root) {
    const section = node('section'); section.append(node('h4', 'جدار الحماية'));
    if (!data.firewall.available) { section.append(node('p', data.firewall.reason)); root.append(section); return; }
    section.append(node('p', 'تعديل الجدار المفعّل لهذا السيرفر فقط. أبقِ منفذ SSH متاحًا لعنوانك؛ لا نغيّر الاشتراك أو نضيف موارد مدفوعة.'));
    for (const rule of data.firewall.rules) section.append(node('code', `${rule.protocol.toUpperCase()} ${(rule.ports.length === 0 ? '—' : rule.ports.join(', '))} ← ${rule.sources.join(', ')}`, 'resource-line'));
    section.append(button('عدل القواعد', () => { draft = { kind: 'firewall', operationId: crypto.randomUUID(), rules: structuredClone(data.firewall.rules) }; changed(); }, busy || pending()));
    if (draft?.kind === 'firewall') {
      const form = node('form', undefined, 'srv-panel resource-form');
      const inputs = [];
      for (const [index, rule] of draft.rules.entries()) {
        const box = node('div', undefined, 'resource-rule'); const protocol = node('select'); protocol.setAttribute('aria-label', 'البروتوكول');
        for (const name of ['tcp', 'udp', 'icmp']) { const option = node('option', name); option.value = name; protocol.append(option); }
        protocol.value = rule.protocol; box.append(protocol);
        const ports = field(box, 'المنافذ مفصولة بفاصلة؛ اتركها فارغة لـ ICMP', rule.ports.join(', ')); ports.required = false;
        const sources = field(box, 'عناوين IP أو CIDR مفصولة بفاصلة', rule.sources.join(', '));
        const remember = () => { rule.protocol = protocol.value; rule.ports = ports.value.split(',').map((part) => part.trim()).filter(Boolean); rule.sources = sources.value.split(',').map((part) => part.trim()).filter(Boolean); };
        protocol.onchange = remember; ports.oninput = remember; sources.oninput = remember;
        box.append(button('احذف القاعدة', removeRule(index), busy || draft.rules.length === 1));
        inputs.push({ protocol, ports, sources }); form.append(box);
      }
      form.append(button('أضف قاعدة', () => { draft.rules.push({ protocol: 'tcp', ports: ['443'], sources: ['0.0.0.0/0'] }); changed(); }, busy || draft.rules.length >= 32));
      const secret = password(form); const submit = node('button', 'أكد حفظ الجدار', 'primary'); submit.type = 'submit'; submit.disabled = busy || pending();
      form.append(button('تراجع', () => { draft = undefined; changed(); }, busy), submit);
      form.onsubmit = async (event) => {
        event.preventDefault(); if (busy) return;
        const rules = inputs.map((row) => ({ protocol: row.protocol.value, ports: row.ports.value.split(',').map((part) => part.trim()).filter(Boolean), sources: row.sources.value.split(',').map((part) => part.trim()).filter(Boolean) }));
        const value = secret.value; secret.value = ''; submit.disabled = true;
        await mutate('firewall', 'PUT', { operationId: draft.operationId, version: data.firewall.version, rules, password: value });
      };
      section.append(form);
    }
    root.append(section);
  }
  function render() {
    if (!selected) return undefined;
    const root = node('section', undefined, 'resource-center');
    root.append(button('رجوع إلى الموارد', () => { close(); changed(); }), node('h3', selected.label),
      button('حدّث الحالة', () => void refresh(), busy));
    if (viewError) { root.append(node('p', viewError, 'srv-error')); return root; }
    if (!data) { root.append(node('p', 'جارٍ قراءة الحالة…')); return root; }
    if (pending()) root.append(node('p', 'هناك تغيير قيد التحقق. لا نرسل تغييرًا جديدًا قبل معرفة نتيجته.', 'srv-note'));
    if (selected.kind === 'domains') dns(root); else { root.append(node('p', `حالة السيرفر لدى المزوّد: ${SERVER_STATE[data.state] ?? 'يحتاج متابعة'}`)); metrics(root); firewall(root); }
    activity(root); return root;
  }
  return { open, close, render };
}

export async function installer(id, token) {
  if (location.protocol !== 'https:' || !/^[a-zA-Z\d_-]{1,100}$/.test(id) || !/^[a-f\d]{64}$/.test(token)) throw new Error('Secure origin and scoped credential required');
  const response = await fetch('/server-monitor.js', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('Collector unavailable');
  const source = await response.arrayBuffer();
  if (source.byteLength === 0 || source.byteLength > 64 * 1024) throw new Error('Collector exceeds budget');
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', source))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const config = btoa(JSON.stringify({ endpoint: new URL(`/api/server-monitor/${encodeURIComponent(id)}`, location.origin).href, token }));
  const url = new URL('/server-monitor.js', location.origin).href;
  return `#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ "$(id -u)" == 0 ]] || { echo 'Run with sudo'; exit 1; }
for NOBEL_MONITOR_DEP in node curl systemctl useradd runuser install sha256sum base64 mktemp; do
  command -v "$NOBEL_MONITOR_DEP" >/dev/null || { echo "Missing requirement: $NOBEL_MONITOR_DEP"; exit 1; }
done
[[ -d /run/systemd/system ]] || { echo 'Linux with systemd is required'; exit 1; }
NOBEL_MONITOR_NODE="$(command -v node)"
NOBEL_MONITOR_NODE="$("$NOBEL_MONITOR_NODE" -p 'require("node:fs").realpathSync(process.execPath)')"
[[ "$NOBEL_MONITOR_NODE" =~ ^/[a-zA-Z0-9_./-]+$ ]] || exit 1
case "$NOBEL_MONITOR_NODE" in /root/*|/home/*) echo 'Install Node.js 22 or newer in /usr/bin or /usr/local/bin'; exit 1;; esac
"$NOBEL_MONITOR_NODE" -e 'if (Number(process.versions.node.split(".")[0]) < 22) process.exit(1)' || { echo 'Node.js 22 or newer is required'; exit 1; }
id nobel-monitor >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin nobel-monitor
[[ "$(id -u nobel-monitor)" -gt 0 ]] || { echo 'Collector account must be unprivileged'; exit 1; }
runuser -u nobel-monitor -- "$NOBEL_MONITOR_NODE" --version >/dev/null
install -d -m 0755 /opt/nobel-monitor
install -d -o root -g nobel-monitor -m 0750 /etc/nobel-monitor
NOBEL_MONITOR_TMP="$(mktemp -d)"
trap 'rm -rf "$NOBEL_MONITOR_TMP"' EXIT
curl --fail --silent --show-error --proto '=https' --tlsv1.2 --max-time 30 '${url}' -o "$NOBEL_MONITOR_TMP/server-monitor.mjs"
printf '%s  %s\n' '${digest}' "$NOBEL_MONITOR_TMP/server-monitor.mjs" | sha256sum --check --status
install -m 0644 "$NOBEL_MONITOR_TMP/server-monitor.mjs" /opt/nobel-monitor/server-monitor.mjs
printf '%s' '${config}' | base64 --decode > "$NOBEL_MONITOR_TMP/config.json"
install -o nobel-monitor -g nobel-monitor -m 0600 "$NOBEL_MONITOR_TMP/config.json" /etc/nobel-monitor/config.json
cat > /etc/systemd/system/nobel-monitor.service <<UNIT
[Unit]
Description=Nobel read-only server resource collector
After=network-online.target
Wants=network-online.target
[Service]
User=nobel-monitor
Group=nobel-monitor
ExecStart=$NOBEL_MONITOR_NODE /opt/nobel-monitor/server-monitor.mjs --config /etc/nobel-monitor/config.json
Restart=on-failure
RestartSec=15
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
MemoryMax=96M
CPUQuota=5%
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable nobel-monitor.service
systemctl restart nobel-monitor.service
echo 'Collector installed. Delete this installation file; it contains a limited token.'
`;
}
