// Planning des lives : données, calcul des occurrences, message Discord, rappels
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const DIR = path.join(__dirname, 'data/planning');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });
const API = 'https://discord.com/api/v10';
const JOUR = 24 * 3600 * 1000;

const DEFAUT = {
  actif: false, salonId: '', messageId: '', salonMessageId: '', salonRappelId: '', roleRappelId: '',
  rappelMinutes: 30, fuseau: 'Europe/Paris', titre: '📅 Planning des lives', description: '', couleur: '#8A2BE2', jours: 7,
  lives: [], rappels: {}, suivant: 1,
};
const PLATEFORMES = { twitch: '🟣 Twitch', youtube: '🔴 YouTube', tiktok: '⚫ TikTok', autre: '🎥 Live' };

function get(guildId) {
  const f = path.join(DIR, `${guildId}.json`);
  let d = {};
  try { d = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* nouveau */ }
  return { ...DEFAUT, ...d, lives: Array.isArray(d.lives) ? d.lives : [], rappels: d.rappels || {} };
}
function save(guildId, data) { fs.writeFileSync(path.join(DIR, `${guildId}.json`), JSON.stringify(data, null, 2)); }

// ── Heures dans un fuseau donné (sans bibliothèque) ──────────
function fuseauValide(tz) { try { new Intl.DateTimeFormat('fr-FR', { timeZone: tz }); return true; } catch { return false; } }
const fmtCache = new Map();
function parts(ts, tz) {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); fmtCache.set(tz, f); }
  const o = {};
  for (const p of f.formatToParts(new Date(ts))) if (p.type !== 'literal') o[p.type] = parseInt(p.value, 10);
  return o;
}
function decalage(ts, tz) { const p = parts(ts, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000; }
// Heure « murale » dans le fuseau -> instant UTC
function murale(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi, 0);
  let t = guess - decalage(guess, tz);
  const o2 = decalage(t, tz);
  if (guess - o2 !== t) t = guess - o2;
  return t;
}
function cleJour(ts, tz) { const p = parts(ts, tz); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; }
function debutJournee(ts, tz) { const p = parts(ts, tz); return murale(p.year, p.month, p.day, 0, 0, tz); }

// ── Occurrences (lives uniques et hebdomadaires) ─────────────
function occurrences(data, de, a) {
  const tz = data.fuseau, res = [];
  for (const live of data.lives) {
    const base = Date.parse(live.debut);
    if (!Number.isFinite(base)) continue;
    const cands = [];
    if (live.recurrence === 'hebdo') {
      const p0 = parts(base, tz);
      const k0 = Math.max(0, Math.floor((de - base) / (7 * JOUR)) - 1);
      for (let k = k0; k < k0 + 400; k++) {
        const dt = new Date(Date.UTC(p0.year, p0.month - 1, p0.day + 7 * k));
        const t = murale(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), p0.hour, p0.minute, tz);
        if (t > a + 8 * JOUR) break;
        cands.push(t);
      }
    } else cands.push(base);
    for (const t of cands) {
      const cle = cleJour(t, tz), ex = (live.exceptions || {})[cle];
      let statut = 'prevu', debut = t;
      if (ex && ex.statut === 'annule') statut = 'annule';
      else if (ex && ex.statut === 'reporte' && Number.isFinite(Date.parse(ex.debut))) { statut = 'reporte'; debut = Date.parse(ex.debut); }
      const dansFenetre = (debut >= de && debut <= a) || (statut === 'annule' && t >= de && t <= a);
      if (!dansFenetre) continue;
      res.push({ liveId: live.id, titre: live.titre, plateforme: live.plateforme, url: live.url, description: live.description || '', dureeMin: live.dureeMin, recurrent: live.recurrence === 'hebdo', cle, origine: t, debut, statut });
    }
  }
  return res.sort((x, y) => x.debut - y.debut);
}

// ── Message de planning (embed) ──────────────────────────────
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function ligne(o) {
  const t = Math.floor(o.debut / 1000);
  const nom = o.url ? `[${o.titre}](${o.url})` : `**${o.titre}**`;
  const pf = PLATEFORMES[o.plateforme] || PLATEFORMES.autre;
  if (o.statut === 'annule') return `~~<t:${Math.floor(o.origine / 1000)}:t> — ${o.titre}~~ ❌ **annulé**`;
  const suite = o.statut === 'reporte' ? ` 🔁 *reporté (prévu à l'origine <t:${Math.floor(o.origine / 1000)}:f>)*` : '';
  return `<t:${t}:t> — ${nom} · ${pf}${suite}`;
}
function construire(data, maintenant = Date.now()) {
  const tz = data.fuseau;
  const de = debutJournee(maintenant, tz);
  const a = de + Math.min(Math.max(data.jours, 1), 14) * JOUR;
  const occ = occurrences(data, de, a);
  const jours = new Map();
  for (const o of occ) {
    const ts = o.statut === 'annule' ? o.origine : o.debut;
    const k = cleJour(ts, tz);
    if (!jours.has(k)) jours.set(k, { ts, lignes: [] });
    jours.get(k).lignes.push(ligne(o));
  }
  const fmt = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' });
  const fields = [...jours.values()].slice(0, 25).map(j => ({ name: cap(fmt.format(new Date(j.ts))), value: j.lignes.join('\n').slice(0, 1024), inline: false }));
  const couleur = /^#[0-9a-fA-F]{6}$/.test(data.couleur) ? parseInt(data.couleur.slice(1), 16) : 0x8a2be2;
  const embed = {
    title: data.titre || '📅 Planning des lives',
    description: [data.description, fields.length ? '' : 'Aucun live prévu pour le moment. 😴'].filter(x => x !== undefined && x !== '').join('\n\n') || undefined,
    color: couleur, fields,
    footer: { text: `Heures affichées dans ton fuseau horaire • planning sur ${Math.min(Math.max(data.jours, 1), 14)} jours` },
  };
  return { embed, occurrences: occ };
}

// ── Discord ──────────────────────────────────────────────────
const entete = () => ({ headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } });

async function publier(guildId, salonId) {
  const d = get(guildId);
  const { embed } = construire(d);
  const corps = { embeds: [embed], allowed_mentions: { parse: [] } };
  if (d.messageId && d.salonMessageId === salonId) {
    try { await axios.patch(`${API}/channels/${salonId}/messages/${d.messageId}`, corps, entete()); return { id: d.messageId, nouveau: false }; }
    catch (err) { if (err.response?.status !== 404) throw err; }
  }
  const r = await axios.post(`${API}/channels/${salonId}/messages`, corps, entete());
  d.messageId = r.data.id; d.salonMessageId = salonId; d.salonId = salonId;
  save(guildId, d);
  return { id: r.data.id, nouveau: true };
}

// Met à jour le message déjà publié (silencieux en cas d'échec)
const dernierEtat = new Map();
async function rafraichir(guildId, force = false) {
  const d = get(guildId);
  if (!d.actif || !d.messageId || !d.salonMessageId) return false;
  const { embed } = construire(d);
  const h = JSON.stringify(embed);
  if (!force && dernierEtat.get(guildId) === h) return false;
  try {
    await axios.patch(`${API}/channels/${d.salonMessageId}/messages/${d.messageId}`, { embeds: [embed], allowed_mentions: { parse: [] } }, entete());
    dernierEtat.set(guildId, h);
    return true;
  } catch (err) { console.error('[planning] mise à jour impossible:', err.response?.data?.message || err.message); return false; }
}

async function envoyerSalon(guildId, contenu, embed) {
  const d = get(guildId);
  const salon = d.salonRappelId || d.salonId;
  if (!salon) return false;
  const corps = { content: contenu, allowed_mentions: d.roleRappelId ? { roles: [d.roleRappelId] } : { parse: [] } };
  if (embed) corps.embeds = [embed];
  await axios.post(`${API}/channels/${salon}/messages`, corps, entete());
  return true;
}
const mention = (d) => (d.roleRappelId ? `<@&${d.roleRappelId}> ` : '');

async function annoncerChangement(guildId, occ, action) {
  const d = get(guildId);
  if (!d.actif) return false;
  const pf = PLATEFORMES[occ.plateforme] || PLATEFORMES.autre;
  const txt = action === 'annuler'
    ? `${mention(d)}❌ **Live annulé** : **${occ.titre}** (${pf}) prévu <t:${Math.floor(occ.origine / 1000)}:F> n'aura pas lieu.`
    : `${mention(d)}🔁 **Live reporté** : **${occ.titre}** (${pf}) a lieu maintenant <t:${Math.floor(occ.debut / 1000)}:F> (<t:${Math.floor(occ.debut / 1000)}:R>) au lieu de <t:${Math.floor(occ.origine / 1000)}:F>.`;
  try { return await envoyerSalon(guildId, txt); } catch (err) { console.error('[planning] annonce impossible:', err.response?.data?.message || err.message); return false; }
}

// Rappels « le live commence dans X minutes »
async function rappels(guildId, maintenant = Date.now()) {
  const d = get(guildId);
  if (!d.actif || !(d.salonRappelId || d.salonId)) return 0;
  const fin = maintenant + d.rappelMinutes * 60000;
  const occ = occurrences(d, maintenant - 5 * 60000, fin).filter(o => o.statut !== 'annule' && o.debut > maintenant - 2 * 60000 && o.debut <= fin);
  let n = 0, change = false;
  for (const o of occ) {
    const cle = `${o.liveId}:${o.cle}:${Math.floor(o.debut / 60000)}`;
    if (d.rappels[cle]) continue;
    d.rappels[cle] = maintenant; change = true;
    save(guildId, d); // on note d'abord : jamais de doublon, même si l'envoi échoue
    const restant = Math.max(0, Math.round((o.debut - maintenant) / 60000));
    const pf = PLATEFORMES[o.plateforme] || PLATEFORMES.autre;
    const embed = { color: 0x8a2be2, title: `🔔 ${o.titre}`, description: `${pf} — début <t:${Math.floor(o.debut / 1000)}:R> (<t:${Math.floor(o.debut / 1000)}:t>)${o.description ? `\n\n${o.description}` : ''}`, url: o.url || undefined };
    try { await envoyerSalon(guildId, `${mention(d)}🔴 **Live dans ${restant} minute(s) !**`, embed); n++; }
    catch (err) { console.error('[planning] rappel impossible:', err.response?.data?.message || err.message); }
  }
  if (change) { // ménage des vieux rappels (> 30 jours)
    const limite = maintenant - 30 * JOUR;
    for (const k of Object.keys(d.rappels)) if (d.rappels[k] < limite) delete d.rappels[k];
    save(guildId, d);
  }
  return n;
}

module.exports = { get, save, DEFAUT, PLATEFORMES, fuseauValide, occurrences, construire, publier, rafraichir, annoncerChangement, rappels, murale, cleJour, debutJournee, parts };
