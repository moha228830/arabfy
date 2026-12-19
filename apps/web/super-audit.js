// The audit log (#221): every privileged attempt, newest first, with who, what, whose and whether it was allowed.
// Reading it is itself written to the log, so the screen says so.
// Native browser modules require explicit JavaScript extensions.
// oxlint-disable-next-line import/extensions
import { api, head, said, registerTab } from './super-kit.js';
// oxlint-disable-next-line import/extensions
import { UI_LOCALE } from './dom.js';

async function render(sheet) {
  const { entries } = await api('/api/super/audit?limit=200');
  sheet.replaceChildren(head('سجلّ التدقيق', 'آخر ٢٠٠ محاولةٍ مميّزة، الأحدث أولًا. قراءة هذا السجلّ تُسجَّل فيه هي أيضًا.'));
  if (!entries?.length) {
    sheet.append(said('لا إدخالات بعد.'));
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'super-scroll';
  const table = document.createElement('table');
  const headRow = document.createElement('tr');
  for (const label of ['الوقت', 'المنفِّذ', 'الإجراء', 'الهدف', 'النتيجة', 'السبب']) headRow.append(Object.assign(document.createElement('th'), { textContent: label }));
  table.append(headRow);
  for (const entry of entries) {
    const row = document.createElement('tr');
    const cell = (text, dir) => {
      const td = Object.assign(document.createElement('td'), { textContent: text ?? '—' });
      if (dir) td.dir = dir;
      return td;
    };
    row.append(
      cell(new Date(entry.at).toLocaleString(UI_LOCALE)),
      cell(entry.actorEmail ?? entry.actor, 'ltr'),
      cell(entry.action, 'ltr'),
      cell(entry.subject, 'ltr'),
      cell(entry.allowed ? 'مسموح' : 'مرفوض'),
      cell(entry.reason),
    );
    if (!entry.allowed) row.style.color = 'var(--danger)';
    table.append(row);
  }
  wrap.append(table);
  sheet.append(wrap);
}

registerTab('audit', 'سجلّ التدقيق', render);
