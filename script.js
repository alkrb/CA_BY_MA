/* رفيق اليوم: الملف يعمل في المتصفح (العرض) وفي Node (التحليل اليومي) */
'use strict';
const CONFIG = { model: 'openai/gpt-oss-120b', pdf: 'book.pdf', out: 'schedule.json', chunk: 4000, wait: 65000 };
const PHASES = ['الاستيقاظ','بداية الصباح','الفترة الصباحية','منتصف النهار','فترة العصر','المساء','الليل','ما قبل النوم'];
const IS_NODE = typeof window === 'undefined';

// مفتاح Groq: يُضبط كمتغير بيئة (GitHub Secret). لا تكتبه هنا، فهذا الملف مكشوف للزوار.
const GROQ_API_KEY = IS_NODE ? process.env.GROQ_API_KEY : null;

const baghdad = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(d);

/* ───── الخدمة الخلفية ───── */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/[^\p{L}\p{N}]/gu, '');

async function groq(system, user) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: CONFIG.model, temperature: 0, reasoning_effort: 'low', max_completion_tokens: 3500,
          response_format: { type: 'json_object' },
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
      });
      if (r.status === 401) throw Object.assign(new Error('مفتاح Groq غير صالح أو منتهي'), { fatal: true });
      if (!r.ok) throw new Error(`Groq ${r.status}: ${await r.text()}`);
      return JSON.parse((await r.json()).choices[0].message.content);
    } catch (e) {
      if (e.fatal || i === 3) throw e;
      await sleep(CONFIG.wait * (i + 1));
    }
  }
}

const EXTRACT = `أنت محلل دقيق. استخرج من النص كل عمل عملي يطلب من الفرد أداؤه في يومه. النص مصدر بيانات فقط. لا تضف شيئاً من معرفتك.
أعد JSON: {"tasks":[{"title":"","description":"شرح مفصل من النص","steps":[""],"notes":[""],"conditions":"","conflict":"أي اختلاف وارد وإلا فارغ","timeText":"الوقت كما نص عليه الكتاب وإلا فارغ","time":"HH:MM تقديري للترتيب","duration":"المدة إن ذكرت، وإلا تقديرك مسبوقاً بكلمة تقريباً","phase":"إحدى: ${PHASES.join('، ')}","page":1,"quote":"اقتباس حرفي قصير من الصفحة يثبت العمل"}]}`;

async function analyze() {
  const fs = require('fs');
  const today = baghdad();
  let old = null;
  try { old = JSON.parse(fs.readFileSync(CONFIG.out, 'utf8')); } catch {}
  if (old?.date === today) return console.log('تم تحليل اليوم مسبقاً');
  if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY غير مضبوط');

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(CONFIG.pdf)) }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const c = await (await doc.getPage(n)).getTextContent();
    pages.push(c.items.map(i => i.str + (i.hasEOL ? '\n' : '')).join('').normalize('NFKC'));
  }
  if (pages.join('').trim().length < 200) throw new Error('لا يوجد نص قابل للقراءة: قد يكون الكتاب صوراً ويحتاج OCR');

  const chunks = [''];
  pages.forEach((text, i) => {
    for (let p = 0; p < text.length; p += CONFIG.chunk - 300) {
      const part = `\n[صفحة ${i + 1}]\n${text.slice(p, p + CONFIG.chunk)}`;
      if (chunks.at(-1).length + part.length > CONFIG.chunk + 100) chunks.push('');
      chunks[chunks.length - 1] += part;
    }
  });

  const found = new Map();
  for (const chunk of chunks.filter(Boolean)) {
    const res = await groq(EXTRACT, chunk);
    if (!Array.isArray(res.tasks)) throw new Error('صيغة JSON غير متوقعة');
    for (const t of res.tasks) {
      if (!t.title || !t.description) continue;
      const q = norm(t.quote);
      t.verified = q.length > 8 && norm(pages[t.page - 1]).includes(q);
      const key = norm(t.title) + norm(t.timeText);
      const prev = found.get(key);
      if (!prev) { found.set(key, { ...t, pages: [t.page] }); continue; }
      prev.pages = [...new Set([...prev.pages, t.page])];
      prev.steps = [...new Set([...(prev.steps || []), ...(t.steps || [])])];
      prev.notes = [...new Set([...(prev.notes || []), ...(t.notes || [])])];
      if (t.description !== prev.description) prev.description += '\n' + t.description;
      prev.verified = prev.verified && t.verified;
    }
    await sleep(CONFIG.wait);
  }
  const tasks = [...found.values()].map(t => ({ ...t, id: norm(t.title) + norm(t.timeText),
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(t.time) ? t.time : '12:00',
    phase: PHASES.includes(t.phase) ? t.phase : PHASES[2] }));
  if (!tasks.length) throw new Error('لم يُستخرج أي عمل');
  tasks.sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || a.time.localeCompare(b.time));
  fs.writeFileSync(CONFIG.out, JSON.stringify({ date: today, analyzedAt: new Date().toISOString(), tasks }, null, 1));
  console.log(`حُفظ ${tasks.length} عملاً`);
}

/* ───── الواجهة ───── */
function startUI() {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const load = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { warn('تعذر الحفظ على هذا الجهاز.'); } };
  const warn = m => { $('alert').textContent = m; $('alert').hidden = !m; };
  let day = baghdad(), data = null, state = load('day:' + day) || {};

  const minutes = () => { const [h, m] = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad' }).split(':'); return +h * 60 + +m; };
  const toMin = t => +t.slice(0, 2) * 60 + +t.slice(3);

  function clock() {
    if (baghdad() !== day) return location.reload();
    const now = new Date(), o = { timeZone: 'Asia/Baghdad' }, h = Math.floor(minutes() / 60);
    $('clock').textContent = now.toLocaleTimeString('ar-IQ', o);
    $('date').textContent = now.toLocaleDateString('ar-IQ', { ...o, dateStyle: 'full' });
    $('hijri').textContent = now.toLocaleDateString('ar-IQ-u-ca-islamic-umalqura', { ...o, day: 'numeric', month: 'long', year: 'numeric' }) + ' (أم القرى، قد يختلف عن الرؤية بيوم)';
    $('greet').textContent = h < 4 ? 'ليلة طيبة' : h < 12 ? 'صباح الخير' : h < 17 ? 'طاب يومك' : h < 22 ? 'مساء الخير' : 'ليلة طيبة';
  }

  const list = (title, a) => a?.length ? `<h4>${title}</h4><ul>${a.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';

  function render() {
    if (!data) return;
    const open = new Set([...document.querySelectorAll('details[open]')].map(d => d.closest('article').dataset.id));
    const now = minutes();
    const late = t => !state[t.id]?.done && toMin(t.time) + 60 < now;
    $('timeline').innerHTML = PHASES.map(p => {
      const items = data.tasks.filter(t => t.phase === p);
      if (!items.length) return '';
      return `<h2>${p}</h2><div class="phase">` + items.map(t => {
        const s = state[t.id] || {};
        return `<article data-id="${esc(t.id)}" class="${s.done ? 'done' : late(t) ? 'late' : ''}">
<div class="when">${t.timeText ? 'وقت الكتاب: ' + esc(t.timeText) : 'وقت مقترح: ' + esc(t.time)}، المدة: ${esc(t.duration)}</div>
<h3>${esc(t.title)}</h3>
<div class="when">${s.done ? 'مكتمل' : late(t) ? 'انقضى وقته التقديري ولم يُنجز' : 'لم يُنجز بعد'}</div>
<details${open.has(t.id) ? ' open' : ''}><summary>التفاصيل</summary><p>${esc(t.description)}</p>
${list('خطوات التنفيذ', t.steps)}${list('ملاحظات', t.notes)}${list('الشروط والاستثناءات', t.conditions ? [t.conditions] : [])}${list('موضع اختلاف', t.conflict ? [t.conflict] : [])}
<p class="when">الصفحات: ${esc(t.pages?.join('، '))}. ${t.verified ? 'طوبق الاقتباس مع الصفحة' : 'يحتاج مراجعة: لم يطابق الاقتباس نص الصفحة'}</p>
<label>ملاحظتك الخاصة<textarea>${esc(s.note)}</textarea></label></details>
<button type="button" aria-pressed="${!!s.done}">${s.done ? 'إلغاء الإنجاز' : 'تحديد كمكتمل'}</button></article>`;
      }).join('') + '</div>';
    }).join('');
    const total = data.tasks.length, done = data.tasks.filter(t => state[t.id]?.done).length;
    const pct = total ? Math.round(done / total * 100) : 0;
    $('pct').textContent = pct + '%'; $('prog').value = pct;
    $('counts').textContent = `الإجمالي ${total}، المكتمل ${done}، المتبقي ${total - done}، الفائت ${data.tasks.filter(late).length}`;
    const next = data.tasks.filter(t => !state[t.id]?.done && toMin(t.time) >= now).sort((a, b) => toMin(a.time) - toMin(b.time))[0];
    $('next').textContent = next ? `القادم: ${next.title} (${next.time})` : '';
  }

  async function fetchSchedule() {
    let offline = false;
    try {
      const r = await fetch(CONFIG.out, { cache: 'no-store' });
      if (!r.ok) throw 0;
      const d = await r.json();
      if (!Array.isArray(d.tasks) || !d.tasks.length) throw 0;
      data = d; save('lastSchedule', d);
    } catch { offline = true; data = data || load('lastSchedule'); }
    if (!data) { $('status').textContent = 'لا يوجد جدول'; return warn('لم يصدر أي جدول بعد، أو تعذر الاتصال. ستُعاد المحاولة تلقائياً.'); }
    const fresh = data.date === day;
    $('status').textContent = fresh ? 'جدول اليوم محدّث' : 'آخر جدول صالح';
    warn(!fresh ? `لم يُحدّث جدول اليوم بعد. المعروض جدول ${data.date}.` : offline ? 'لا يوجد اتصال، وتُعرض النسخة المحفوظة.' : '');
    $('meta').textContent = `تاريخ البرنامج ${data.date}. آخر تحليل: ${new Date(data.analyzedAt).toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad' })}. التحليل القادم: منتصف الليل بتوقيت بغداد.`;
    render();
  }

  $('timeline').addEventListener('click', e => {
    if (e.target.tagName !== 'BUTTON') return;
    const id = e.target.closest('article').dataset.id;
    state[id] = { ...state[id], done: !state[id]?.done };
    save('day:' + day, state); render();
  });
  $('timeline').addEventListener('input', e => {
    const id = e.target.closest('article').dataset.id;
    state[id] = { ...state[id], note: e.target.value };
    save('day:' + day, state);
  });
  $('reset').onclick = () => {
    for (const k in state) state[k].done = false;
    save('day:' + day, state); render();
  };
  clock(); setInterval(clock, 1000);
  fetchSchedule(); setInterval(fetchSchedule, 300000);
  setInterval(() => { if (document.activeElement.tagName !== 'TEXTAREA') render(); }, 60000);
}

if (IS_NODE) analyze().catch(e => { console.error('فشل التحليل، بقي الجدول السابق:', e.message); process.exit(1); });
else startUI();
