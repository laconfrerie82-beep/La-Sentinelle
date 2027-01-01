require('dotenv').config();
const express = require('express');
const session = require('express-session');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { DEFAULT_EMBEDS } = require('../embedConfig');
const { getChaines, saveChaines, getNextId } = require('../chainesUtils');
const holder = require('../clientHolder');
const tagsMod = require('../tags');
const planningMod = require('../planning');
const carteMod = require('../carteMsg');
const ticketsLib = require('../ticketsLib');

const app = express();
app.set('trust proxy', 1);

const PORT = process.env.PORT || 3000;
const DISCORD_CLIENT_ID = process.env.CLIENT_ID;
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const REDIRECT_URI = 'https://la-sentinelle-production.up.railway.app/auth/callback';
const API = 'https://discord.com/api/v10';
const bot = () => ({ headers: { Authorization: `Bot ${process.env.DISCORD_TOKEN}` } });

// ── Middlewares ──────────────────────────────────────────────
app.use(express.json({ limit: '1mb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'jirito-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24, httpOnly: true, sameSite: 'lax' },
}));

// L'ancienne page séparée d'édition d'embeds est remplacée par le dashboard
app.get(['/embeds', '/embeds.html'], (req, res) => res.redirect('/dashboard'));

app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-store'),
}));

// ── Données ──────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  bienvenue: { actif: false, salonId: '', message: 'Bienvenue sur le serveur {user} ! Tu es notre {count}ème membre.', mention: true, embed: true, mp: false, moment: 'arrivee' },
  reglement: { salonId: '', messageId: '', roleAcceptationId: '', emoji: '✅', titre: 'Règlement du serveur', contenu: '', mode: 'reaction', roleNonValideId: '', motCle: '', lectureMinSecondes: 15 },
  automod: { actif: false, supprimerAuto: true, avertirMembre: true, salonLogsId: '', motsInterdits: [] },
  structure: { categories: [] },
  tickets: ticketsLib.DEFAUT,
  tags: { actif: false, format: '[{tag}] {pseudo}', regles: [], reappliquer: true, anciens: [] },
  niveaux: { actif: false, xpParMessage: 15, xpParMinuteVocal: 8, cooldownMessages: 60, salonAnnonceId: '', recompenses: [] },
};

const isId = (v) => typeof v === 'string' && /^\d{5,25}$/.test(v);
const bool = (v) => v === true || v === 'true';

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function getConfig(guildId) {
  const file = path.join(__dirname, '../data/configs', `${guildId}.json`);
  const saved = readJson(file, {});
  const out = {};
  for (const k of Object.keys(DEFAULT_CONFIG)) out[k] = { ...DEFAULT_CONFIG[k], ...(saved[k] || {}) };
  return out;
}
function saveConfig(guildId, data) {
  const dir = path.join(__dirname, '../data/configs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${guildId}.json`), JSON.stringify(data, null, 2));
}
function getEmbeds(guildId) {
  const file = path.join(__dirname, '../data/embeds', `${guildId}.json`);
  const saved = readJson(file, {});
  const out = {};
  for (const k of Object.keys(DEFAULT_EMBEDS)) out[k] = { ...DEFAULT_EMBEDS[k], ...(saved[k] || {}) };
  return out;
}
function saveEmbeds(guildId, data) {
  const dir = path.join(__dirname, '../data/embeds');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${guildId}.json`), JSON.stringify(data, null, 2));
}

// ── Sécurité ─────────────────────────────────────────────────
function canManage(g) {
  if (g.owner) return true;
  try {
    const p = BigInt(g.permissions);
    return (p & 0x8n) === 0x8n || (p & 0x20n) === 0x20n; // Administrateur ou Gérer le serveur
  } catch { return false; }
}

function requireAuth(req, res, next) {
  if (!req.session.user) {
    if (req.path.startsWith('/api/')) return res.status(401).json({ success: false, error: 'Session expirée' });
    return res.redirect('/login');
  }
  next();
}
function requireGuild(req, res, next) {
  if (!req.session.guildId) {
    if (req.path.startsWith('/api/')) return res.status(409).json({ success: false, error: 'Aucun serveur sélectionné' });
    return res.redirect('/select-server');
  }
  next();
}
const page = (file) => (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', file));
};

// ── Authentification ─────────────────────────────────────────
app.get('/login', page('login.html'));

app.get('/auth/discord', (req, res) => {
  const url = `https://discord.com/oauth2/authorize?client_id=${DISCORD_CLIENT_ID}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&response_type=code&scope=identify+guilds`;
  res.redirect(url);
});

app.get('/auth/callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.redirect('/login');
  try {
    const tokenRes = await axios.post(`${API}/oauth2/token`,
      new URLSearchParams({ client_id: DISCORD_CLIENT_ID, client_secret: DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const auth = { headers: { Authorization: `Bearer ${tokenRes.data.access_token}` } };
    const userRes = await axios.get(`${API}/users/@me`, auth);
    const guildsRes = await axios.get(`${API}/users/@me/guilds`, auth);
    req.session.user = { id: userRes.data.id, username: userRes.data.username, avatar: userRes.data.avatar };
    req.session.guilds = guildsRes.data;
    req.session.guildId = null;
    res.redirect('/select-server');
  } catch (err) {
    console.error('Erreur OAuth:', err.response?.data || err.message);
    res.redirect('/login?error=1');
  }
});

app.get('/auth/logout', (req, res) => { req.session.destroy(() => res.redirect('/login')); });

// ── Choix du serveur ─────────────────────────────────────────
app.get('/select-server', requireAuth, page('select-server.html'));

app.get('/api/guilds', requireAuth, async (req, res) => {
  try {
    const botGuilds = await axios.get(`${API}/users/@me/guilds`, bot());
    const botIds = botGuilds.data.map(g => g.id);
    const list = (req.session.guilds || [])
      .filter(g => botIds.includes(g.id) && canManage(g))
      .map(g => ({ id: g.id, name: g.name, icon: g.icon }));
    res.json(list);
  } catch { res.json([]); }
});

app.post('/api/select-guild', requireAuth, async (req, res) => {
  const guildId = req.body.guildId;
  const g = (req.session.guilds || []).find(x => x.id === guildId);
  if (!isId(guildId) || !g || !canManage(g)) {
    return res.status(403).json({ success: false, error: 'Tu ne peux pas configurer ce serveur.' });
  }
  try {
    await axios.get(`${API}/guilds/${guildId}`, bot()); // le bot doit être présent
  } catch {
    return res.status(404).json({ success: false, error: "Le bot n'est pas sur ce serveur." });
  }
  req.session.guildId = guildId;
  res.json({ success: true });
});

// ── Pages ────────────────────────────────────────────────────
app.get('/dashboard', requireAuth, requireGuild, page('dashboard.html'));
app.get('/', (req, res) => res.redirect(req.session.user ? '/dashboard' : '/login'));

// ── API : infos ──────────────────────────────────────────────
app.get('/api/user', requireAuth, (req, res) => res.json(req.session.user));

app.get('/api/guild', requireAuth, requireGuild, (req, res) => {
  const g = (req.session.guilds || []).find(x => x.id === req.session.guildId);
  res.json({ id: req.session.guildId, name: g?.name || 'Serveur inconnu', icon: g?.icon || null });
});

app.get('/api/guild/channels', requireAuth, requireGuild, async (req, res) => {
  try {
    const r = await axios.get(`${API}/guilds/${req.session.guildId}/channels`, bot());
    const cats = Object.fromEntries(r.data.filter(c => c.type === 4).map(c => [c.id, c.name]));
    res.json(r.data.filter(c => c.type === 0 || c.type === 5)
      .sort((a, b) => a.position - b.position)
      .map(c => ({ id: c.id, name: c.name, category: cats[c.parent_id] || '' })));
  } catch { res.json([]); }
});

app.get('/api/guild/roles', requireAuth, requireGuild, async (req, res) => {
  try {
    const r = await axios.get(`${API}/guilds/${req.session.guildId}/roles`, bot());
    res.json(r.data.filter(x => x.id !== req.session.guildId && !x.managed)
      .sort((a, b) => b.position - a.position)
      .map(x => ({ id: x.id, name: x.name, color: x.color })));
  } catch { res.json([]); }
});

// ── API : configuration ──────────────────────────────────────
app.get('/api/config', requireAuth, requireGuild, (req, res) => res.json(getConfig(req.session.guildId)));

app.post('/api/config/bienvenue', requireAuth, requireGuild, (req, res) => {
  const config = getConfig(req.session.guildId);
  const b = req.body, t = config.bienvenue;
  if (b.actif !== undefined) t.actif = bool(b.actif);
  if (b.salonId !== undefined) t.salonId = String(b.salonId);
  if (b.message !== undefined) t.message = String(b.message).slice(0, 1500);
  if (b.mention !== undefined) t.mention = bool(b.mention);
  if (b.embed !== undefined) t.embed = bool(b.embed);
  if (b.mp !== undefined) t.mp = bool(b.mp);
  if (['arrivee', 'validation'].includes(b.moment)) t.moment = b.moment;
  saveConfig(req.session.guildId, config);
  res.json({ success: true });
});

app.post('/api/config/reglement', requireAuth, requireGuild, (req, res) => {
  const config = getConfig(req.session.guildId);
  const b = req.body, t = config.reglement;
  if (b.titre !== undefined) t.titre = String(b.titre).slice(0, 200);
  if (b.contenu !== undefined) t.contenu = String(b.contenu).slice(0, 4000);
  if (b.roleAcceptationId !== undefined) t.roleAcceptationId = String(b.roleAcceptationId);
  if (b.emoji !== undefined && String(b.emoji).trim()) t.emoji = String(b.emoji).trim().slice(0, 16);
  if (['reaction', 'bouton'].includes(b.mode)) t.mode = b.mode;
  if (b.roleNonValideId !== undefined) t.roleNonValideId = isId(String(b.roleNonValideId)) ? String(b.roleNonValideId) : '';
  if (b.motCle !== undefined) t.motCle = String(b.motCle).trim().slice(0, 60);
  if (b.lectureMinSecondes !== undefined) t.lectureMinSecondes = Math.min(Math.max(parseInt(b.lectureMinSecondes, 10) || 0, 0), 120);
  if (t.roleNonValideId && t.roleNonValideId === t.roleAcceptationId) return res.json({ success: false, error: 'Le rôle « non validé » doit être différent du rôle de validation.' });
  saveConfig(req.session.guildId, config);
  res.json({ success: true });
});

app.post('/api/config/automod', requireAuth, requireGuild, (req, res) => {
  const config = getConfig(req.session.guildId);
  const b = req.body, t = config.automod;
  if (b.actif !== undefined) t.actif = bool(b.actif);
  if (b.supprimerAuto !== undefined) t.supprimerAuto = bool(b.supprimerAuto);
  if (b.avertirMembre !== undefined) t.avertirMembre = bool(b.avertirMembre);
  if (b.salonLogsId !== undefined) t.salonLogsId = String(b.salonLogsId);
  saveConfig(req.session.guildId, config);
  res.json({ success: true });
});

app.post('/api/config/automod/mot', requireAuth, requireGuild, (req, res) => {
  const config = getConfig(req.session.guildId);
  const mot = String(req.body.mot || '').toLowerCase().trim().slice(0, 100);
  if (!mot) return res.json({ success: false, error: 'Mot vide' });
  const list = config.automod.motsInterdits;
  if (req.body.action === 'ajouter' && !list.includes(mot)) list.push(mot);
  if (req.body.action === 'supprimer') config.automod.motsInterdits = list.filter(x => x !== mot);
  saveConfig(req.session.guildId, config);
  res.json({ success: true, mots: config.automod.motsInterdits });
});

app.post('/api/config/niveaux', requireAuth, requireGuild, (req, res) => {
  const config = getConfig(req.session.guildId);
  const b = req.body, t = config.niveaux;
  const int = (v, min, max) => Math.min(max, Math.max(min, parseInt(v, 10) || min));
  if (b.actif !== undefined) t.actif = bool(b.actif);
  if (b.xpParMessage !== undefined) t.xpParMessage = int(b.xpParMessage, 1, 1000);
  if (b.xpParMinuteVocal !== undefined) t.xpParMinuteVocal = int(b.xpParMinuteVocal, 1, 1000);
  if (b.cooldownMessages !== undefined) t.cooldownMessages = int(b.cooldownMessages, 0, 3600);
  if (b.salonAnnonceId !== undefined) t.salonAnnonceId = String(b.salonAnnonceId);
  if (Array.isArray(b.recompenses)) {
    t.recompenses = b.recompenses
      .filter(r => r && isId(String(r.roleId)) && parseInt(r.niveau, 10) > 0)
      .map(r => ({ niveau: parseInt(r.niveau, 10), roleId: String(r.roleId) }))
      .sort((a, c) => a.niveau - c.niveau)
      .slice(0, 50);
  }
  saveConfig(req.session.guildId, config);
  res.json({ success: true });
});

// ── API : tickets ────────────────────────────────────────────
app.get('/api/guild/categories', requireAuth, requireGuild, async (req, res) => {
  try {
    const r = await axios.get(`${API}/guilds/${req.session.guildId}/channels`, bot());
    res.json(r.data.filter(c => c.type === 4).sort((a, b) => a.position - b.position).map(c => ({ id: c.id, name: c.name })));
  } catch { res.json([]); }
});
app.post('/api/config/tickets', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId, config = getConfig(guildId), t = config.tickets, b = req.body || {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  try {
    for (const [k, type] of [['categorieId', 4], ['salonLogsId', 0]]) {
      if (b[k] === undefined) continue;
      if (b[k] === '') { t[k] = ''; continue; }
      if (!isId(String(b[k]))) return res.json({ success: false, error: 'Identifiant invalide.' });
      const ch = await axios.get(`${API}/channels/${b[k]}`, bot());
      if (ch.data.guild_id !== guildId || (type === 4 && ch.data.type !== 4)) return res.json({ success: false, error: k === 'categorieId' ? 'Choisis une catégorie de ce serveur.' : "Ce salon n'appartient pas à ce serveur." });
      t[k] = String(b[k]);
    }
  } catch (err) { return res.json({ success: false, error: friendlyError(err) }); }
  if (b.actif !== undefined) t.actif = bool(b.actif);
  if (b.pingStaff !== undefined) t.pingStaff = bool(b.pingStaff);
  if (b.transcript !== undefined) t.transcript = bool(b.transcript);
  if (b.max !== undefined) t.max = Math.min(Math.max(parseInt(b.max, 10) || 1, 1), 5);
  if (b.message !== undefined) t.message = str(b.message, 1500);
  if (Array.isArray(b.rolesStaffIds)) t.rolesStaffIds = [...new Set(b.rolesStaffIds.map(String).filter(isId))].slice(0, 10);
  if (Array.isArray(b.motifs)) {
    const vus = new Set();
    const m = [];
    for (const x of b.motifs.slice(0, 25)) {
      const label = str(x && x.label, 80).trim(); if (!label) continue;
      let id = ticketsLib.slug(x.id || label).slice(0, 30) || 'motif'; const base = id; let i = 2;
      while (vus.has(id)) id = `${base}-${i++}`;
      vus.add(id); m.push({ id, emoji: str(x.emoji, 40).trim(), label });
    }
    if (!m.length) return res.json({ success: false, error: 'Garde au moins un motif.' });
    t.motifs = m;
  }
  if (t.actif && !t.categorieId) return res.json({ success: false, error: "Choisis d'abord la catégorie où seront créés les tickets." });
  saveConfig(guildId, config);
  res.json({ success: true, tickets: t });
});

// ── API : embeds ─────────────────────────────────────────────
app.get('/api/embeds', requireAuth, requireGuild, (req, res) => res.json(getEmbeds(req.session.guildId)));
app.get('/api/embeds/defaults', requireAuth, (req, res) => res.json(DEFAULT_EMBEDS));

app.post('/api/embeds', requireAuth, requireGuild, (req, res) => {
  const incoming = req.body || {};
  const clean = getEmbeds(req.session.guildId);
  for (const mod of Object.keys(DEFAULT_EMBEDS)) {
    const e = incoming[mod];
    if (!e || typeof e !== 'object') continue;
    const str = (v, n) => String(v ?? '').slice(0, n);
    clean[mod] = {
      couleur: /^#[0-9a-fA-F]{6}$/.test(e.couleur) ? e.couleur : '#5865F2',
      titre: str(e.titre, 256),
      description: str(e.description, 4096),
      image: str(e.image, 500),
      thumbnail: ['aucun', 'avatar', 'serveur', 'custom'].includes(e.thumbnail) ? e.thumbnail : 'aucun',
      thumbnailUrl: str(e.thumbnailUrl, 500),
      footer: str(e.footer, 2048),
      footerIcon: ['aucun', 'serveur', 'custom'].includes(e.footerIcon) ? e.footerIcon : 'aucun',
      footerIconUrl: str(e.footerIconUrl, 500),
      timestamp: !!e.timestamp,
      champs: (Array.isArray(e.champs) ? e.champs : []).slice(0, 25).map(c => ({
        actif: !!c.actif, nom: str(c.nom, 256), valeur: str(c.valeur, 1024), inline: !!c.inline,
      })),
      style: e.style === 'carte' ? 'carte' : 'embed',
      banniere: str(e.banniere, 500),
      boutons: epBoutons(e.boutons),
    };
  }
  saveEmbeds(req.session.guildId, clean);
  res.json({ success: true });
});

function fill(str, vars) {
  if (typeof str !== 'string') return '';
  let s = str;
  for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v ?? ''));
  return s;
}
function cleanVars(v) {
  const out = {};
  if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      if (/^\w{1,30}$/.test(k) && (typeof val === 'string' || typeof val === 'number')) out[k] = String(val).slice(0, 4000);
    }
  }
  return out;
}
function toDiscordEmbed(cfg, vars) {
  const e = {};
  const color = parseInt(String(cfg.couleur || '#5865F2').replace('#', ''), 16);
  e.color = Number.isNaN(color) ? 0x5865f2 : color;
  const title = fill(cfg.titre, vars); if (title) e.title = title.slice(0, 256);
  const desc = fill(cfg.description, vars); if (desc) e.description = desc.slice(0, 4096);
  const img = fill(cfg.image, vars); if (/^https?:\/\//.test(img)) e.image = { url: img };
  let thumb = '';
  if (cfg.thumbnail === 'avatar') thumb = vars.avatarUrl || '';
  else if (cfg.thumbnail === 'serveur') thumb = vars.serveurIcon || '';
  else if (cfg.thumbnail === 'custom') thumb = cfg.thumbnailUrl || '';
  if (/^https?:\/\//.test(thumb)) e.thumbnail = { url: thumb };
  const fields = (cfg.champs || []).filter(c => c.actif).slice(0, 25).map(c => ({
    name: (fill(c.nom, vars) || '\u200b').slice(0, 256),
    value: (fill(c.valeur, vars) || '\u200b').slice(0, 1024),
    inline: !!c.inline,
  }));
  if (fields.length) e.fields = fields;
  const footer = fill(cfg.footer, vars);
  if (footer) {
    e.footer = { text: footer.slice(0, 2048) };
    if (cfg.footerIcon === 'serveur' && /^https?:\/\//.test(vars.serveurIcon || '')) e.footer.icon_url = vars.serveurIcon;
    else if (cfg.footerIcon === 'custom' && /^https?:\/\//.test(cfg.footerIconUrl || '')) e.footer.icon_url = cfg.footerIconUrl;
  }
  if (cfg.timestamp) e.timestamp = new Date().toISOString();
  return e;
}

const KEYCAPS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function friendlyError(err) {
  const d = err.response?.data;
  if (d?.code === 50001 || d?.code === 50013) {
    return "Le bot n'a pas accès à ce salon. Vérifie ses permissions : Voir le salon, Envoyer des messages, Intégrer des liens, Ajouter des réactions.";
  }
  if (d?.code === 10003) return 'Salon introuvable.';
  if (d?.errors) return `Discord a refusé l'embed : ${JSON.stringify(d.errors).slice(0, 300)}`;
  return d?.message || err.message;
}

app.post('/api/embeds/publier', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId;
  const { module: mod, salonId, variables, update, mentionRoleId, boutons, reactions } = req.body || {};
  const fail = (error, status = 400) => res.status(status).json({ success: false, error });

  if (!DEFAULT_EMBEDS[mod]) return fail('Module inconnu.');
  if (!isId(String(salonId))) return fail('Choisis un salon.');

  try {
    // Le salon doit appartenir au serveur configuré
    const ch = await axios.get(`${API}/channels/${salonId}`, bot());
    if (ch.data.guild_id !== guildId) return fail("Ce salon n'appartient pas à ce serveur.", 403);

    const config = getConfig(guildId);
    let vars = cleanVars(variables);
    if (mod === 'reglement') {
      vars = { ...vars, titre: config.reglement.titre, contenu: config.reglement.contenu, emoji: config.reglement.emoji };
    }
    const parBouton = mod === 'reglement' && config.reglement.mode === 'bouton';
    let embedCfg = getEmbeds(guildId)[mod];
    if (parBouton) { // le texte complet s'affiche dans la fenêtre de lecture : le message public n'est qu'une invitation
      embedCfg = { ...embedCfg };
      if (String(embedCfg.description || '').trim() === '{contenu}') {
        embedCfg.description = "Pour accéder au serveur, clique sur le bouton ci-dessous.\nLe règlement s'affichera **page par page**, uniquement pour toi : lis-le en entier, puis accepte-le pour recevoir ton rôle.";
      }
      if (/R[ée]agis avec/.test(embedCfg.footer || '')) embedCfg.footer = 'Clique sur le bouton pour lire et accepter';
    }
    const useCarte = carteMod.estCarte(embedCfg);
    const roleOk = isId(String(mentionRoleId));
    const liens = (Array.isArray(boutons) ? boutons : []).slice(0, 5)
      .filter(b => b && /^https?:\/\//.test(b.url || ''))
      .map(b => ({ type: 2, style: 5, label: String(b.label || 'Lien').slice(0, 80), url: b.url }));
    const boutonRegl = { type: 2, style: 1, label: 'Lire et accepter le règlement', emoji: { name: '📖' }, custom_id: 'regl:lire' };
    if (parBouton) {
      if (!config.reglement.contenu || !config.reglement.contenu.trim()) return fail('Rédige le texte du règlement (il sera lu page par page) avant de publier.');
      if (!config.reglement.roleAcceptationId) return fail('Choisis le rôle donné après acceptation, puis sauvegarde.');
    }
    let embed = null, body;
    if (useCarte) {
      body = carteMod.payload(embedCfg, vars, {
        mention: roleOk ? `<@&${mentionRoleId}>` : '', allowed: roleOk ? { roles: [String(mentionRoleId)] } : { parse: [] },
        boutonsExtra: parBouton ? [boutonRegl] : liens,
      });
      if (!body) return fail('La carte est vide : ajoute une bannière, un titre ou un texte.');
    } else {
      embed = toDiscordEmbed(embedCfg, vars);
      if (!embed.title && !embed.description && !embed.fields) return fail("L'embed est vide : ajoute un titre, une description ou un champ.");
      body = { embeds: [embed] };
      if (roleOk) {
        body.content = `<@&${mentionRoleId}>`;
        body.allowed_mentions = { roles: [String(mentionRoleId)] };
      } else {
        body.allowed_mentions = { parse: [] };
      }
      if (liens.length) body.components = [{ type: 1, components: liens }];
      if (parBouton) body.components = [{ type: 1, components: [boutonRegl] }];
    }

    // Mise à jour du règlement déjà publié
    if (mod === 'reglement' && update) {
      const r = config.reglement;
      if (!r.salonId || !r.messageId) return fail('Aucun règlement publié à mettre à jour.');
      await axios.patch(`${API}/channels/${r.salonId}/messages/${r.messageId}`, useCarte ? body : { embeds: [embed], components: parBouton ? body.components : [] }, bot());
      return res.json({ success: true, messageId: r.messageId });
    }

    const sent = await axios.post(`${API}/channels/${salonId}/messages`, body, bot());
    const messageId = sent.data.id;
    let warning;

    const emojis = mod === 'reglement'
      ? (parBouton ? [] : [config.reglement.emoji])
      : (Array.isArray(reactions) ? reactions.filter(x => KEYCAPS.includes(x)).slice(0, 10) : []);
    try {
      for (const emoji of emojis) {
        await axios.put(`${API}/channels/${salonId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`, null, bot());
        if (emojis.length > 1) await sleep(400);
      }
    } catch (err) {
      warning = `Message publié, mais la réaction n'a pas pu être ajoutée : ${friendlyError(err)}`;
    }

    if (mod === 'reglement') {
      config.reglement.salonId = String(salonId);
      config.reglement.messageId = messageId;
      saveConfig(guildId, config);
    }
    res.json({ success: true, messageId, warning });
  } catch (err) {
    console.error('Erreur publication embed:', err.response?.data || err.message);
    res.status(400).json({ success: false, error: friendlyError(err) });
  }
});

// ── API : embeds personnalisés (libres, enregistrés, publiables partout) ──
const EP_DIR = path.join(__dirname, '..', 'data', 'embedsperso');
function epGet(guildId) {
  try { const d = JSON.parse(fs.readFileSync(path.join(EP_DIR, `${guildId}.json`), 'utf8')); return { suivant: d.suivant || 1, liste: Array.isArray(d.liste) ? d.liste : [] }; }
  catch { return { suivant: 1, liste: [] }; }
}
function epSave(guildId, d) { fs.mkdirSync(EP_DIR, { recursive: true }); fs.writeFileSync(path.join(EP_DIR, `${guildId}.json`), JSON.stringify(d, null, 2)); }
function epClean(e) {
  e = e && typeof e === 'object' ? e : {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  return {
    couleur: /^#[0-9a-fA-F]{6}$/.test(e.couleur) ? e.couleur : '#5865F2',
    titre: str(e.titre, 256), description: str(e.description, 4096), image: str(e.image, 500),
    thumbnail: ['aucun', 'serveur', 'custom'].includes(e.thumbnail) ? e.thumbnail : 'aucun', thumbnailUrl: str(e.thumbnailUrl, 500),
    footer: str(e.footer, 2048), footerIcon: ['aucun', 'serveur', 'custom'].includes(e.footerIcon) ? e.footerIcon : 'aucun', footerIconUrl: str(e.footerIconUrl, 500),
    timestamp: !!e.timestamp,
    champs: (Array.isArray(e.champs) ? e.champs : []).slice(0, 25).map(c => ({ actif: !!c.actif, nom: str(c.nom, 256), valeur: str(c.valeur, 1024), inline: !!c.inline })),
  };
}
function epBoutons(b) {
  return (Array.isArray(b) ? b : []).slice(0, 5)
    .filter(x => x && /^https?:\/\/\S+$/.test(String(x.url || '')) && String(x.label || '').trim())
    .map(x => ({ label: String(x.label).trim().slice(0, 80), url: String(x.url).slice(0, 500) }));
}
function epCarte(c) {
  c = c && typeof c === 'object' ? c : {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  const url = (v) => /^https?:\/\/\S+$/.test(String(v || '')) ? String(v).slice(0, 500) : '';
  return {
    couleur: /^#[0-9a-fA-F]{6}$/.test(c.couleur) ? c.couleur : '#8A2BE2',
    banniere: url(c.banniere), titre: str(c.titre, 256), description: str(c.description, 1500), bandeau: url(c.bandeau),
    blocs: (Array.isArray(c.blocs) ? c.blocs : []).slice(0, 6).map(b => ({ titre: str(b.titre, 100), texte: str(b.texte, 500) })).filter(b => b.titre || b.texte),
    separateur: c.separateur !== false,
  };
}
// Message « carte » (composants Discord modernes) : bannière, texte, bandeau, blocs, séparateur, boutons
function epPayloadCarte(item, serveur, mentionRoleId, menu) {
  const c = item.carte || epCarte({}), f = (t) => fill(t, { serveur });
  const inner = [];
  if (c.banniere) inner.push({ type: 12, items: [{ media: { url: c.banniere } }] });
  const txt = [c.titre ? `## ${f(c.titre)}` : '', f(c.description)].filter(Boolean).join('\n');
  if (txt) inner.push({ type: 10, content: txt.slice(0, 1900) });
  if (c.bandeau) inner.push({ type: 12, items: [{ media: { url: c.bandeau } }] });
  const blocs = c.blocs.map(b => [b.titre ? `**${f(b.titre)}**` : '', f(b.texte)].filter(Boolean).join('\n')).join('\n\n');
  if (blocs) inner.push({ type: 10, content: blocs.slice(0, 1900) });
  const boutons = (item.boutons || []).map(x => ({ type: 2, style: 5, label: x.label, url: x.url }));
  if (boutons.length) {
    if (c.separateur) inner.push({ type: 14, divider: true, spacing: 1 });
    inner.push({ type: 1, components: boutons });
  }
  if (menu) inner.splice(inner.length - (boutons.length ? (c.separateur ? 2 : 1) : 0), 0, menu);
  const container = { type: 17, accent_color: parseInt(c.couleur.slice(1), 16), components: inner };
  const components = [];
  if (isId(String(mentionRoleId))) components.push({ type: 10, content: `<@&${mentionRoleId}>` });
  components.push(container);
  return { flags: 32768, components, allowed_mentions: isId(String(mentionRoleId)) ? { roles: [String(mentionRoleId)] } : { parse: [] } };
}

// ── Images hébergées par le panel (servies sur /media) ──
const MEDIA_DIR = path.join(__dirname, '..', 'data', 'medias');
app.use('/media', express.static(MEDIA_DIR, { maxAge: '7d', index: false, dotfiles: 'deny' }));
function typeImage(b) {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}
app.post('/api/medias', requireAuth, requireGuild, express.raw({ type: () => true, limit: '8mb' }), (req, res) => {
  const guildId = req.session.guildId;
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.json({ success: false, error: 'Aucune image reçue.' });
  const ext = typeImage(req.body);
  if (!ext) return res.json({ success: false, error: 'Format non accepté : utilise PNG, JPG, GIF ou WEBP.' });
  const dossier = path.join(MEDIA_DIR, guildId);
  fs.mkdirSync(dossier, { recursive: true });
  if (fs.readdirSync(dossier).length >= 200) return res.json({ success: false, error: "Limite de 200 images atteinte : supprime-en d'abord." });
  const slug = String(req.query.nom || 'image').replace(/\.[^.]*$/, '').normalize('NFD').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'image';
  const fichier = `${require('crypto').randomBytes(5).toString('hex')}-${slug}.${ext}`;
  fs.writeFileSync(path.join(dossier, fichier), req.body);
  res.json({ success: true, url: `${req.protocol}://${req.get('host')}/media/${guildId}/${fichier}`, nom: fichier });
});
app.get('/api/medias', requireAuth, requireGuild, (req, res) => {
  const guildId = req.session.guildId, dossier = path.join(MEDIA_DIR, guildId);
  let liste = [];
  try { liste = fs.readdirSync(dossier).map(n => ({ nom: n, url: `${req.protocol}://${req.get('host')}/media/${guildId}/${n}`, date: fs.statSync(path.join(dossier, n)).mtimeMs })).sort((a, b) => b.date - a.date); } catch { /* aucun */ }
  res.json({ success: true, liste });
});
app.delete('/api/medias/:nom', requireAuth, requireGuild, (req, res) => {
  const nom = path.basename(String(req.params.nom));
  try { fs.unlinkSync(path.join(MEDIA_DIR, req.session.guildId, nom)); res.json({ success: true }); }
  catch { res.json({ success: false, error: 'Image introuvable.' }); }
});

async function epServeurInfo(guildId) {
  try { const g = await axios.get(`${API}/guilds/${guildId}`, bot()); return { serveur: g.data.name, serveurIcon: g.data.icon ? `https://cdn.discordapp.com/icons/${guildId}/${g.data.icon}.png?size=128` : '' }; }
  catch { return { serveur: '', serveurIcon: '' }; }
}

app.get('/api/embeds-perso', requireAuth, requireGuild, (req, res) => res.json({ success: true, liste: epGet(req.session.guildId).liste }));

app.post('/api/embeds-perso', requireAuth, requireGuild, (req, res) => {
  const guildId = req.session.guildId, b = req.body || {}, d = epGet(guildId);
  const nom = String(b.nom || '').trim().slice(0, 80);
  if (!nom) return res.json({ success: false, error: 'Donne un nom à ton embed (pour le retrouver dans la liste).' });
  const ticket = !!b.ticket, embed = epClean(b.embed), boutons = epBoutons(b.boutons), type = b.type === 'carte' ? 'carte' : 'embed', carte = epCarte(b.carte);
  let item = b.id ? d.liste.find(x => x.id === parseInt(b.id, 10)) : null;
  if (b.id && !item) return res.json({ success: false, error: 'Embed introuvable.' });
  if (!item) {
    if (d.liste.length >= 50) return res.json({ success: false, error: "Limite de 50 embeds atteinte : supprime-en d'abord." });
    item = { id: d.suivant++, publications: [] }; d.liste.push(item);
  }
  Object.assign(item, { nom, type, ticket, embed, carte, boutons, maj: new Date().toISOString() });
  epSave(guildId, d);
  res.json({ success: true, id: item.id, liste: d.liste });
});

app.delete('/api/embeds-perso/:id', requireAuth, requireGuild, (req, res) => {
  const guildId = req.session.guildId, d = epGet(guildId), n = d.liste.length;
  d.liste = d.liste.filter(x => x.id !== parseInt(req.params.id, 10));
  if (d.liste.length === n) return res.json({ success: false, error: 'Embed introuvable.' });
  epSave(guildId, d);
  res.json({ success: true, liste: d.liste });
});

// Publier dans un salon (nouveau message) ou mettre à jour un message déjà publié
app.post('/api/embeds-perso/:id/publier', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId, b = req.body || {}, d = epGet(guildId);
  const item = d.liste.find(x => x.id === parseInt(req.params.id, 10));
  if (!item) return res.json({ success: false, error: 'Embed introuvable.' });
  try {
    const vars = await epServeurInfo(guildId);
    const carte = item.type === 'carte';
    let embed = null;
    if (carte) {
      const c = item.carte || {};
      if (!c.banniere && !c.titre && !c.description && !c.bandeau && !(c.blocs || []).length) return res.json({ success: false, error: 'La carte est vide : ajoute un titre, un texte ou une image.' });
    } else {
      embed = toDiscordEmbed(item.embed, vars);
      if (!embed.title && !embed.description && !embed.fields) return res.json({ success: false, error: "L'embed est vide : ajoute un titre, une description ou un champ." });
    }
    let menu = null;
    if (item.ticket) {
      const tk = ticketsLib.lire(getConfig(guildId));
      if (!tk.categorieId) return res.json({ success: false, error: "Configure d'abord l'onglet Tickets (choisis la catégorie), puis republie." });
      menu = ticketsLib.menu(tk);
    }
    const components = [
      ...(item.boutons && item.boutons.length ? [{ type: 1, components: item.boutons.map(x => ({ type: 2, style: 5, label: x.label, url: x.url })) }] : []),
      ...(menu ? [menu] : []),
    ];
    if (b.messageId) { // mise à jour d'une publication existante
      const pub = item.publications.find(p => p.messageId === String(b.messageId));
      if (!pub) return res.json({ success: false, error: 'Publication introuvable.' });
      try { await axios.patch(`${API}/channels/${pub.salonId}/messages/${pub.messageId}`, carte ? epPayloadCarte(item, vars.serveur, pub.mentionRoleId, menu) : { embeds: [embed], components }, bot()); }
      catch (err) {
        if (err.response?.status === 404) { item.publications = item.publications.filter(p => p !== pub); epSave(guildId, d); return res.json({ success: false, error: 'Ce message a été supprimé sur Discord : je l\'ai retiré de la liste.', liste: d.liste }); }
        throw err;
      }
      pub.maj = new Date().toISOString(); epSave(guildId, d);
      return res.json({ success: true, mis_a_jour: true, liste: d.liste });
    }
    if (!isId(String(b.salonId))) return res.json({ success: false, error: 'Choisis un salon.' });
    const ch = await axios.get(`${API}/channels/${b.salonId}`, bot());
    if (ch.data.guild_id !== guildId) return res.json({ success: false, error: "Ce salon n'appartient pas à ce serveur." });
    let body;
    if (carte) body = epPayloadCarte(item, vars.serveur, b.mentionRoleId, menu);
    else {
      body = { embeds: [embed], allowed_mentions: { parse: [] } };
      if (isId(String(b.mentionRoleId))) { body.content = `<@&${b.mentionRoleId}>`; body.allowed_mentions = { roles: [String(b.mentionRoleId)] }; }
      if (components.length) body.components = components;
    }
    const sent = await axios.post(`${API}/channels/${b.salonId}/messages`, body, bot());
    item.publications.push({ salonId: String(b.salonId), messageId: sent.data.id, date: new Date().toISOString(), mentionRoleId: isId(String(b.mentionRoleId)) ? String(b.mentionRoleId) : '' });
    item.publications = item.publications.slice(-20);
    epSave(guildId, d);
    res.json({ success: true, liste: d.liste });
  } catch (err) { res.json({ success: false, error: friendlyError(err) }); }
});

app.delete('/api/embeds-perso/:id/publications/:messageId', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId, d = epGet(guildId);
  const item = d.liste.find(x => x.id === parseInt(req.params.id, 10));
  const pub = item && item.publications.find(p => p.messageId === req.params.messageId);
  if (!pub) return res.json({ success: false, error: 'Publication introuvable.' });
  let supprime = true;
  try { await axios.delete(`${API}/channels/${pub.salonId}/messages/${pub.messageId}`, bot()); } catch (err) { if (err.response?.status !== 404) supprime = false; }
  if (supprime) { item.publications = item.publications.filter(p => p !== pub); epSave(guildId, d); }
  res.json(supprime ? { success: true, liste: d.liste } : { success: false, error: "Impossible de supprimer le message (il faut la permission « Gérer les messages » dans ce salon)." });
});

// ── API : rôles & tags ───────────────────────────────────────
const PERMS = {
  voirSalons: 1n << 10n, envoyerMessages: 1n << 11n, integrerLiens: 1n << 14n, joindreFichiers: 1n << 15n,
  reactions: 1n << 6n, emojisExternes: 1n << 18n, historique: 1n << 16n, invitations: 1n << 0n,
  changerPseudo: 1n << 26n, connecter: 1n << 20n, parler: 1n << 21n, video: 1n << 9n,
  gererMessages: 1n << 13n, mentionnerTous: 1n << 17n, gererPseudos: 1n << 27n,
  exclure: 1n << 40n, expulser: 1n << 1n, bannir: 1n << 2n,
};
const PERMS_ALL = Object.values(PERMS).reduce((a, b) => a | b, 0n);

function roleError(err) {
  const c = err.response?.data?.code;
  if (c === 50013) return "Le bot n'a pas la permission « Gérer les rôles », ou son rôle est placé sous celui que tu modifies. Monte le rôle du bot dans Paramètres du serveur > Rôles.";
  if (c === 50035 && JSON.stringify(err.response?.data?.errors || {}).includes('icon')) return "Discord refuse l'icône : il faut un serveur boosté niveau 2, et une image PNG/JPEG de moins de 256 Ko.";
  if (c === 30005) return 'Ce serveur a atteint la limite de 250 rôles.';
  if (c === 10011) return 'Rôle introuvable.';
  return err.response?.data?.message || err.message;
}

async function botTopPosition(guildId) {
  const m = await axios.get(`${API}/guilds/${guildId}/members/${DISCORD_CLIENT_ID}`, bot());
  const roles = await axios.get(`${API}/guilds/${guildId}/roles`, bot());
  const mine = roles.data.filter(r => m.data.roles.includes(r.id));
  return { roles: roles.data, top: mine.reduce((a, r) => Math.max(a, r.position), 0) };
}

function permsFromBody(obj, base = 0n) {
  let p = base & ~PERMS_ALL;           // on garde ce que le panel ne gère pas
  for (const [k, bit] of Object.entries(PERMS)) if (bool(obj?.[k])) p |= bit;
  return p;
}
function cleanRoleBody(b) {
  const name = String(b.name || '').trim().slice(0, 100);
  let color = parseInt(String(b.color || '').replace('#', ''), 16);
  if (!Number.isFinite(color) || color < 0 || color > 0xFFFFFF) color = 0;
  const out = { name, color };
  if (b.iconRemove === true) out.icon = null;
  else if (typeof b.icon === 'string' && b.icon) {
    const m = /^data:image\/(png|jpeg|gif);base64,([A-Za-z0-9+/=]+)$/.exec(b.icon);
    if (!m || Buffer.from(m[2], 'base64').length > 256 * 1024) out.iconError = true;
    else out.icon = b.icon;
  }
  return out;
}

app.get('/api/roles', requireAuth, requireGuild, async (req, res) => {
  try {
    const guildId = req.session.guildId;
    const { roles, top } = await botTopPosition(guildId);
    res.json({
      success: true,
      roles: roles.filter(r => r.id !== guildId).sort((a, b) => b.position - a.position).map(r => {
        const p = BigInt(r.permissions || '0');
        const permissions = {};
        for (const [k, bit] of Object.entries(PERMS)) permissions[k] = (p & bit) === bit;
        return { id: r.id, name: r.name, color: r.color, hoist: !!r.hoist, mentionable: !!r.mentionable,
          managed: !!r.managed, editable: !r.managed, permissions };
      }),
    });
  } catch (err) { res.status(400).json({ success: false, error: roleError(err) }); }
});

app.post('/api/roles', requireAuth, requireGuild, async (req, res) => {
  const b = req.body || {};
  const { name, color, icon, iconError } = cleanRoleBody(b);
  if (!name) return res.json({ success: false, error: 'Donne un nom au rôle.' });
  if (iconError) return res.json({ success: false, error: 'Icône invalide (PNG, JPEG ou GIF, 256 Ko maximum).' });
  try {
    const r = await axios.post(`${API}/guilds/${req.session.guildId}/roles`, {
      name, color, hoist: bool(b.hoist), mentionable: bool(b.mentionable),
      permissions: permsFromBody(b.permissions).toString(),
      ...(icon ? { icon } : {}),
    }, { headers: { ...bot().headers, 'X-Audit-Log-Reason': encodeURIComponent(`Panel : ${req.session.user.username}`) } });
    res.json({ success: true, id: r.data.id });
  } catch (err) { res.status(400).json({ success: false, error: roleError(err) }); }
});

app.patch('/api/roles/:id', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId;
  const id = req.params.id;
  if (!isId(id)) return res.json({ success: false, error: 'Rôle invalide.' });
  const b = req.body || {};
  const { name, color, icon, iconError } = cleanRoleBody(b);
  if (!name) return res.json({ success: false, error: 'Donne un nom au rôle.' });
  if (iconError) return res.json({ success: false, error: 'Icône invalide (PNG, JPEG ou GIF, 256 Ko maximum).' });
  try {
    const { roles, top } = await botTopPosition(guildId);
    const role = roles.find(r => r.id === id);
    if (!role || id === guildId) return res.json({ success: false, error: 'Rôle introuvable.' });
    if (role.managed) return res.json({ success: false, error: 'Ce rôle est géré par une intégration : impossible de le modifier.' });
    await axios.patch(`${API}/guilds/${guildId}/roles/${id}`, {
      name, color, hoist: bool(b.hoist), mentionable: bool(b.mentionable),
      permissions: permsFromBody(b.permissions, BigInt(role.permissions || '0')).toString(),
      ...(icon !== undefined ? { icon } : {}),
    }, { headers: { ...bot().headers, 'X-Audit-Log-Reason': encodeURIComponent(`Panel : ${req.session.user.username}`) } });
    res.json({ success: true });
  } catch (err) { res.status(400).json({ success: false, error: roleError(err) }); }
});

app.delete('/api/roles/:id', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId;
  const id = req.params.id;
  if (!isId(id)) return res.json({ success: false, error: 'Rôle invalide.' });
  try {
    const { roles, top } = await botTopPosition(guildId);
    const role = roles.find(r => r.id === id);
    if (!role || id === guildId) return res.json({ success: false, error: 'Rôle introuvable.' });
    if (role.managed) return res.json({ success: false, error: 'Ce rôle est géré par une intégration : impossible de le supprimer.' });
    await axios.delete(`${API}/guilds/${guildId}/roles/${id}`, { headers: { ...bot().headers, 'X-Audit-Log-Reason': encodeURIComponent(`Panel : ${req.session.user.username}`) } });
    res.json({ success: true });
  } catch (err) { res.status(400).json({ success: false, error: roleError(err) }); }
});

app.post('/api/config/tags', requireAuth, requireGuild, (req, res) => {
  const b = req.body || {};
  const format = String(b.format || '').trim();
  if (format.split('{pseudo}').length !== 2) return res.json({ success: false, error: 'Le format doit contenir {pseudo} exactement une fois.' });
  if (format.split('{tag}').length > 2) return res.json({ success: false, error: 'Le format ne peut contenir {tag} qu\'une seule fois.' });
  if (format.length > 40) return res.json({ success: false, error: 'Format trop long.' });
  const regles = [];
  const vus = new Set();
  for (const r of Array.isArray(b.regles) ? b.regles.slice(0, 25) : []) {
    const roleId = r && r.roleId === 'everyone' ? 'everyone' : String(r?.roleId || '');
    const tag = String(r?.tag || '').replace(/[\r\n]/g, '').trim();
    if (!tag) continue;
    if (tag.length > 12) return res.json({ success: false, error: `Le tag « ${tag.slice(0, 12)}… » dépasse 12 caractères.` });
    if (roleId !== 'everyone' && !isId(roleId)) continue;
    if (vus.has(roleId)) continue;
    vus.add(roleId);
    regles.push({ roleId, tag });
  }
  for (const r of regles) {
    const m = tagsMod.morceaux(format, r.tag);
    if (m.pre.length + m.suf.length > 20) return res.json({ success: false, error: 'Format trop long : il ne resterait pas assez de place pour le pseudo.' });
  }
  const config = getConfig(req.session.guildId);
  const prev = config.tags || {};
  const anciens = Array.isArray(prev.anciens) ? prev.anciens.slice() : [];
  const note = (f, t) => { if (f && t && !anciens.find(a => a.format === f && a.tag === t)) anciens.push({ format: f, tag: t }); };
  for (const r of Array.isArray(prev.regles) ? prev.regles : []) note(prev.format, r.tag);
  for (const r of regles) note(format, r.tag);
  config.tags = { actif: bool(b.actif), format, regles, reappliquer: bool(b.reappliquer), anciens: anciens.slice(-60) };
  saveConfig(req.session.guildId, config);
  res.json({ success: true, tags: config.tags });
});

app.post('/api/tags/appliquer', requireAuth, requireGuild, async (req, res) => {
  const mode = req.body?.mode === 'retirer' ? 'retirer' : 'appliquer';
  const guild = holder.client?.guilds.cache.get(req.session.guildId);
  if (!guild) return res.json({ success: false, error: 'Bot indisponible, réessaie dans un instant.' });
  const r = await tagsMod.lancer(guild, mode);
  res.json(r.ok ? { success: true } : { success: false, error: r.error });
});

app.get('/api/tags/statut', requireAuth, requireGuild, (req, res) => res.json(tagsMod.statut(req.session.guildId)));

// ── API : structure du serveur (ajout uniquement) ────────────
const TYPES_SALON = { texte: 0, vocal: 2, annonce: 5, forum: 15 };
const TYPE_NOM = { 0: 'texte', 2: 'vocal', 5: 'annonce', 15: 'forum' };
const normNom = (s) => String(s || '').toLowerCase().trim().replace(/\s+/g, '-')
  .replace(/[^\p{L}\p{N}\p{M}_\-\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
const sleep2 = (ms) => new Promise(r => setTimeout(r, ms));

function cleanStructure(b) {
  const cats = [];
  let total = 0;
  for (const c of Array.isArray(b?.categories) ? b.categories.slice(0, 30) : []) {
    const nom = String(c?.nom || '').trim().slice(0, 100);
    if (!nom) continue;
    const salons = [];
    for (const s of Array.isArray(c.salons) ? c.salons.slice(0, 50) : []) {
      const sn = String(s?.nom || '').trim().slice(0, 100);
      const type = TYPES_SALON[s?.type] !== undefined ? s.type : 'texte';
      if (!sn || ++total > 200) continue;
      salons.push({ nom: sn, type });
    }
    cats.push({ nom, reserveRoleId: isId(String(c.reserveRoleId)) ? String(c.reserveRoleId) : '', salons });
  }
  return { categories: cats };
}

app.get('/api/structure', requireAuth, requireGuild, (req, res) => {
  res.json(getConfig(req.session.guildId).structure || { categories: [] });
});

app.post('/api/config/structure', requireAuth, requireGuild, (req, res) => {
  const structure = cleanStructure(req.body);
  const config = getConfig(req.session.guildId);
  config.structure = structure;
  saveConfig(req.session.guildId, config);
  res.json({ success: true, structure });
});

// Lit l'organisation actuelle du serveur pour la charger dans l'éditeur
app.get('/api/structure/importer', requireAuth, requireGuild, async (req, res) => {
  try {
    const r = await axios.get(`${API}/guilds/${req.session.guildId}/channels`, bot());
    const all = r.data.slice().sort((a, b) => a.position - b.position);
    const cats = all.filter(c => c.type === 4);
    const mk = (c) => ({ nom: c.name, type: TYPE_NOM[c.type] });
    const out = cats.map(c => ({ nom: c.name, reserveRoleId: '', salons: all.filter(x => x.parent_id === c.id && TYPE_NOM[x.type]).map(mk) }));
    const libres = all.filter(x => !x.parent_id && x.type !== 4 && TYPE_NOM[x.type]);
    if (libres.length) out.unshift({ nom: '(sans catégorie)', reserveRoleId: '', libre: true, salons: libres.map(mk) });
    res.json({ success: true, structure: cleanStructure({ categories: out.filter(c => !c.libre).concat([]) }), libres: libres.length });
  } catch (err) { res.status(400).json({ success: false, error: err.response?.data?.message || err.message }); }
});

async function creer(guildId, body, raison) {
  const h = { headers: { ...bot().headers, 'X-Audit-Log-Reason': encodeURIComponent(raison) } };
  for (let essai = 0; essai < 2; essai++) {
    try { return (await axios.post(`${API}/guilds/${guildId}/channels`, body, h)).data; }
    catch (err) {
      const wait = err.response?.status === 429 ? Math.ceil((err.response.data?.retry_after || 1) * 1000) : 0;
      if (!wait || essai) throw err;
      await sleep2(wait + 100);
    }
  }
}

// Compare le plan à l'existant : ce qu'il faut créer, déplacer, supprimer
async function analyser(guildId, plan, cfg) {
  const exist = (await axios.get(`${API}/guilds/${guildId}/channels`, bot())).data;
  let guildInfo = {};
  try { guildInfo = (await axios.get(`${API}/guilds/${guildId}`, bot())).data || {}; } catch { /* facultatif */ }
  const proteges = new Map(); // id -> raison
  const prot = (id, raison) => { if (isId(String(id))) proteges.set(String(id), raison); };
  prot(cfg.bienvenue?.salonId, 'salon de bienvenue'); prot(cfg.reglement?.salonId, 'salon du règlement');
  prot(cfg.automod?.salonLogsId, 'logs de l\'auto-modération'); prot(cfg.niveaux?.salonAnnonceId, 'annonces de niveau');
  try { for (const c of getChaines(guildId)) prot(c.salonAnnonceId, 'annonces de chaîne'); } catch { /* aucun */ }
  for (const k of ['rules_channel_id', 'public_updates_channel_id', 'system_channel_id', 'afk_channel_id', 'safety_alerts_channel_id']) prot(guildInfo[k], 'salon système de Discord');

  const reclame = new Set(), deplacer = [], cree = [];
  const catIds = new Map(); // index plan -> id existant
  plan.categories.forEach((cat, i) => {
    const c = exist.find(x => x.type === 4 && normNom(x.name) === normNom(cat.nom));
    if (c) { catIds.set(i, c.id); reclame.add(c.id); }
  });
  // 1) salons déjà au bon endroit
  const manquants = [];
  plan.categories.forEach((cat, i) => cat.salons.forEach(s => {
    const catId = catIds.get(i);
    const m = catId && exist.find(x => x.parent_id === catId && !reclame.has(x.id) && normNom(x.name) === normNom(s.nom));
    if (m) reclame.add(m.id); else manquants.push({ i, s });
  }));
  // 2) salons existants ailleurs : on les déplace (messages conservés)
  for (const { i, s } of manquants) {
    const m = exist.find(x => TYPE_NOM[x.type] && x.type !== 4 && !reclame.has(x.id) && TYPES_SALON[s.type] === x.type && normNom(x.name) === normNom(s.nom));
    if (m) { reclame.add(m.id); deplacer.push({ id: m.id, nom: m.name, i, s }); } else cree.push({ i, s });
  }
  const salonsSup = [], gardes = [];
  for (const c of exist) {
    if (c.type === 4 || reclame.has(c.id)) continue;
    if (!TYPE_NOM[c.type]) { gardes.push({ nom: c.name, raison: 'type non géré (stage, etc.)' }); continue; }
    if (proteges.has(c.id)) { gardes.push({ nom: c.name, raison: proteges.get(c.id) }); continue; }
    salonsSup.push(c);
  }
  const supIds = new Set(salonsSup.map(c => c.id)), partent = new Set(deplacer.map(d => d.id));
  const catsSup = [];
  for (const c of exist) {
    if (c.type !== 4 || reclame.has(c.id)) continue;
    const reste = exist.filter(x => x.parent_id === c.id && !supIds.has(x.id) && !partent.has(x.id));
    if (reste.length) gardes.push({ nom: c.name, raison: 'catégorie contenant des salons conservés' });
    else catsSup.push(c);
  }
  return { exist, catIds, cree, deplacer, salonsSup, catsSup, gardes };
}

app.post('/api/structure/apercu', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId;
  const config = getConfig(guildId);
  const plan = config.structure || { categories: [] };
  if (!plan.categories.length) return res.json({ success: false, error: 'Le plan est vide : ajoute des catégories et sauvegarde.' });
  try {
    const a = await analyser(guildId, plan, config);
    res.json({ success: true, apercu: {
      aCreer: a.cree.map(x => x.s.nom), aDeplacer: a.deplacer.map(x => x.nom),
      aSupprimer: [...a.salonsSup.map(c => `${TYPE_NOM[c.type] === 'vocal' ? '🔊' : '#'} ${c.name}`), ...a.catsSup.map(c => `📁 ${c.name}`)],
      proteges: a.gardes,
    } });
  } catch (err) { res.status(400).json({ success: false, error: err.response?.data?.message || err.message }); }
});

app.post('/api/structure/appliquer', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId;
  const config = getConfig(guildId);
  const plan = config.structure || { categories: [] };
  if (!plan.categories.length) return res.json({ success: false, error: 'Le plan est vide : ajoute des catégories et sauvegarde.' });
  const nettoyer = req.body?.supprimer === true;
  if (nettoyer && req.body?.confirmation !== 'SUPPRIMER') return res.json({ success: false, error: 'Confirmation manquante : tape SUPPRIMER pour valider la suppression.' });
  const raison = `Panel : ${req.session.user.username}`;
  const h = { headers: { ...bot().headers, 'X-Audit-Log-Reason': encodeURIComponent(raison) } };
  const rapport = { crees: [], deplaces: [], supprimes: [], existants: 0, erreurs: [] };
  try {
    const a = await analyser(guildId, plan, config);
    const exist = a.exist;
    if (exist.length + plan.categories.length > 480) return res.json({ success: false, error: 'Trop de salons : proche de la limite de 500 de Discord.' });
    const catId = new Map(a.catIds);
    const aCreer = new Set(a.cree.map(x => x.s));
    if (!nettoyer) a.deplacer.forEach(d => aCreer.add(d.s)); // mode ajout : jamais de déplacement, on crée
    for (let i = 0; i < plan.categories.length; i++) {
      const cat = plan.categories[i];
      try {
        if (catId.has(i)) rapport.existants++;
        else {
          const perms = cat.reserveRoleId ? [
            { id: guildId, type: 0, deny: '1024' },
            { id: cat.reserveRoleId, type: 0, allow: '1024' },
            { id: DISCORD_CLIENT_ID, type: 1, allow: String(1024 | 2048 | 1048576) },
          ] : undefined;
          const c = await creer(guildId, { name: cat.nom, type: 4, ...(perms ? { permission_overwrites: perms } : {}) }, raison);
          catId.set(i, c.id); exist.push(c); rapport.crees.push(`📁 ${cat.nom}`); await sleep2(350);
        }
        for (const s of cat.salons) {
          try {
            if (!aCreer.has(s)) {
              const d = nettoyer && a.deplacer.find(x => x.s === s);
              if (d) {
                await axios.patch(`${API}/channels/${d.id}`, { parent_id: catId.get(i) }, h);
                rapport.deplaces.push(`${s.nom} → ${cat.nom}`); await sleep2(350);
              } else rapport.existants++;
              continue;
            }
            const n = await creer(guildId, { name: s.nom, type: TYPES_SALON[s.type], parent_id: catId.get(i) }, raison);
            exist.push(n); rapport.crees.push(`${s.type === 'vocal' ? '🔊' : '#'} ${s.nom}`); await sleep2(350);
          } catch (err) { rapport.erreurs.push(`${s.nom} : ${err.response?.data?.message || err.message}`); }
        }
      } catch (err) { rapport.erreurs.push(`${cat.nom} : ${err.response?.data?.message || err.message}`); }
    }
    if (nettoyer) {
      for (const c of [...a.salonsSup, ...a.catsSup]) {
        try {
          await axios.delete(`${API}/channels/${c.id}`, h);
          rapport.supprimes.push(`${c.type === 4 ? '📁' : (TYPE_NOM[c.type] === 'vocal' ? '🔊' : '#')} ${c.name}`); await sleep2(350);
        } catch (err) { rapport.erreurs.push(`suppression de ${c.name} : ${err.response?.data?.message || err.message}`); }
      }
      rapport.proteges = a.gardes;
      try { // remet l'ordre du plan
        const now = (await axios.get(`${API}/guilds/${guildId}/channels`, bot())).data;
        const ids = []; 
        plan.categories.forEach((cat, i) => {
          const c = now.find(x => x.type === 4 && normNom(x.name) === normNom(cat.nom));
          if (c) ids.push({ cat: c, salons: cat.salons.map(s => now.find(x => x.parent_id === c.id && normNom(x.name) === normNom(s.nom))).filter(Boolean) });
        });
        const cibles = new Set(ids.map(x => x.cat.id));
        const autres = now.filter(x => x.type === 4 && !cibles.has(x.id)).sort((p, q) => p.position - q.position);
        const ordre = ids.map(x => x.cat).concat(autres);
        await axios.patch(`${API}/guilds/${guildId}/channels`, ordre.map((c, k) => ({ id: c.id, position: k })), h);
        for (const x of ids) {
          if (x.salons.length) await axios.patch(`${API}/guilds/${guildId}/channels`, x.salons.map((c, k) => ({ id: c.id, position: k, parent_id: x.cat.id })), h);
          await sleep2(300);
        }
        rapport.ordre = true;
      } catch (err) { rapport.erreurs.push(`ordre : ${err.response?.data?.message || err.message}`); }
    }
    res.json({ success: true, rapport });
  } catch (err) { res.status(400).json({ success: false, error: err.response?.data?.code === 50013 ? 'Le bot n\'a pas la permission « Gérer les salons ».' : (err.response?.data?.message || err.message) }); }
});

// ── API : planning des lives ─────────────────────────────────
const PLAN_PF = ['twitch', 'youtube', 'tiktok', 'autre'];
function vuePlanning(guildId) {
  const d = planningMod.get(guildId);
  const de = planningMod.debutJournee(Date.now(), d.fuseau);
  const occ = planningMod.occurrences(d, de, de + 14 * 24 * 3600 * 1000);
  const { lives, rappels, suivant, ...reglages } = d;
  return { planning: reglages, lives, occurrences: occ, apercu: planningMod.construire(d).embed };
}
async function salonDuServeur(guildId, salonId) {
  if (!isId(String(salonId))) return false;
  const ch = await axios.get(`${API}/channels/${salonId}`, bot());
  return ch.data.guild_id === guildId;
}

app.get('/api/planning', requireAuth, requireGuild, (req, res) => res.json({ success: true, ...vuePlanning(req.session.guildId) }));

app.post('/api/planning/config', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId, b = req.body || {}, d = planningMod.get(guildId);
  try {
    for (const k of ['salonId', 'salonRappelId']) {
      if (b[k] === undefined) continue;
      if (b[k] === '') d[k] = '';
      else if (await salonDuServeur(guildId, b[k])) d[k] = String(b[k]);
      else return res.json({ success: false, error: "Ce salon n'appartient pas à ce serveur." });
    }
  } catch (err) { return res.json({ success: false, error: friendlyError(err) }); }
  if (b.actif !== undefined) d.actif = bool(b.actif);
  if (b.roleRappelId !== undefined) d.roleRappelId = isId(String(b.roleRappelId)) ? String(b.roleRappelId) : '';
  if (b.rappelMinutes !== undefined) d.rappelMinutes = Math.min(Math.max(parseInt(b.rappelMinutes, 10) || 30, 5), 720);
  if (b.fuseau !== undefined) { if (!planningMod.fuseauValide(String(b.fuseau))) return res.json({ success: false, error: 'Fuseau horaire inconnu.' }); d.fuseau = String(b.fuseau); }
  if (b.titre !== undefined) d.titre = String(b.titre).slice(0, 200);
  if (b.description !== undefined) d.description = String(b.description).slice(0, 1500);
  if (b.couleur !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(b.couleur))) d.couleur = String(b.couleur);
  if (b.jours !== undefined) d.jours = Math.min(Math.max(parseInt(b.jours, 10) || 7, 1), 14);
  planningMod.save(guildId, d);
  planningMod.rafraichir(guildId, true).catch(() => {});
  res.json({ success: true, ...vuePlanning(guildId) });
});

function nettoyerLive(b, ancien = {}) {
  const titre = String(b.titre ?? ancien.titre ?? '').trim().slice(0, 100);
  if (!titre) return { error: 'Donne un titre au live.' };
  const plateforme = PLAN_PF.includes(b.plateforme) ? b.plateforme : (ancien.plateforme || 'twitch');
  const url = String(b.url ?? ancien.url ?? '').trim().slice(0, 300);
  if (url && !/^https?:\/\//.test(url)) return { error: "Le lien doit commencer par http:// ou https://." };
  const debut = Date.parse(b.debut ?? ancien.debut);
  if (!Number.isFinite(debut)) return { error: 'Date et heure invalides.' };
  const dureeMin = Math.min(Math.max(parseInt(b.dureeMin ?? ancien.dureeMin, 10) || 120, 15), 720);
  const recurrence = (b.recurrence ?? ancien.recurrence) === 'hebdo' ? 'hebdo' : 'aucune';
  return { live: { titre, plateforme, url, debut: new Date(debut).toISOString(), dureeMin, recurrence, description: String(b.description ?? ancien.description ?? '').slice(0, 300) } };
}

app.post('/api/planning/lives', requireAuth, requireGuild, (req, res) => {
  const guildId = req.session.guildId, d = planningMod.get(guildId);
  if (d.lives.length >= 100) return res.json({ success: false, error: 'Limite de 100 lives atteinte.' });
  const r = nettoyerLive(req.body || {});
  if (r.error) return res.json({ success: false, error: r.error });
  d.lives.push({ id: d.suivant, ...r.live, exceptions: {} }); d.suivant++;
  planningMod.save(guildId, d);
  planningMod.rafraichir(guildId, true).catch(() => {});
  res.json({ success: true, ...vuePlanning(guildId) });
});

app.patch('/api/planning/lives/:id', requireAuth, requireGuild, (req, res) => {
  const guildId = req.session.guildId, d = planningMod.get(guildId);
  const live = d.lives.find(x => x.id === parseInt(req.params.id, 10));
  if (!live) return res.json({ success: false, error: 'Live introuvable.' });
  const r = nettoyerLive(req.body || {}, live);
  if (r.error) return res.json({ success: false, error: r.error });
  if (r.live.debut !== live.debut || r.live.recurrence !== live.recurrence) live.exceptions = {}; // l'horaire change : les anciennes exceptions n'ont plus de sens
  Object.assign(live, r.live);
  planningMod.save(guildId, d);
  planningMod.rafraichir(guildId, true).catch(() => {});
  res.json({ success: true, ...vuePlanning(guildId) });
});

app.delete('/api/planning/lives/:id', requireAuth, requireGuild, (req, res) => {
  const guildId = req.session.guildId, d = planningMod.get(guildId);
  const n = d.lives.length;
  d.lives = d.lives.filter(x => x.id !== parseInt(req.params.id, 10));
  if (d.lives.length === n) return res.json({ success: false, error: 'Live introuvable.' });
  planningMod.save(guildId, d);
  planningMod.rafraichir(guildId, true).catch(() => {});
  res.json({ success: true, ...vuePlanning(guildId) });
});

// Annuler, reporter ou rétablir UNE occurrence (utile pour les lives hebdomadaires)
app.post('/api/planning/occurrence', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId, b = req.body || {}, d = planningMod.get(guildId);
  const live = d.lives.find(x => x.id === parseInt(b.liveId, 10));
  if (!live) return res.json({ success: false, error: 'Live introuvable.' });
  const cle = String(b.cle || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cle)) return res.json({ success: false, error: 'Date invalide.' });
  live.exceptions = live.exceptions || {};
  const action = b.action;
  if (action === 'retablir') delete live.exceptions[cle];
  else if (action === 'annuler') live.exceptions[cle] = { statut: 'annule' };
  else if (action === 'reporter') {
    const t = Date.parse(b.debut);
    if (!Number.isFinite(t)) return res.json({ success: false, error: 'Nouvelle date invalide.' });
    live.exceptions[cle] = { statut: 'reporte', debut: new Date(t).toISOString() };
  } else return res.json({ success: false, error: 'Action inconnue.' });
  planningMod.save(guildId, d);
  const de = planningMod.debutJournee(Date.now(), d.fuseau) - 24 * 3600 * 1000;
  const occ = planningMod.occurrences(d, de, de + 400 * 24 * 3600 * 1000).find(o => o.liveId === live.id && o.cle === cle);
  let annonce = false;
  if (occ && (action === 'annuler' || action === 'reporter') && bool(b.annoncer)) annonce = await planningMod.annoncerChangement(guildId, occ, action);
  planningMod.rafraichir(guildId, true).catch(() => {});
  res.json({ success: true, annonce, ...vuePlanning(guildId) });
});

app.post('/api/planning/publier', requireAuth, requireGuild, async (req, res) => {
  const guildId = req.session.guildId, d = planningMod.get(guildId);
  const salonId = String(req.body?.salonId || d.salonId || '');
  try {
    if (!(await salonDuServeur(guildId, salonId))) return res.json({ success: false, error: 'Choisis le salon du planning.' });
    const r = await planningMod.publier(guildId, salonId);
    res.json({ success: true, nouveau: r.nouveau, ...vuePlanning(guildId) });
  } catch (err) { res.json({ success: false, error: friendlyError(err) }); }
});

// ── API : chaînes ────────────────────────────────────────────
const URL_PLATEFORMES = { youtube: ['youtube.com', 'youtu.be'], twitch: ['twitch.tv'], tiktok: ['tiktok.com'] };

app.get('/api/chaines', requireAuth, requireGuild, (req, res) => res.json(getChaines(req.session.guildId)));

app.post('/api/chaines', requireAuth, requireGuild, (req, res) => {
  const b = req.body || {};
  const plateforme = String(b.plateforme || '');
  const nom = String(b.nom || '').trim().slice(0, 80);
  const url = String(b.url || '').trim().slice(0, 300);
  if (!URL_PLATEFORMES[plateforme]) return res.json({ success: false, error: 'Plateforme invalide.' });
  if (!nom) return res.json({ success: false, error: 'Donne un nom à la chaîne.' });
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return res.json({ success: false, error: "L'URL n'est pas valide." }); }
  if (!URL_PLATEFORMES[plateforme].some(d => host === d || host.endsWith(`.${d}`))) {
    return res.json({ success: false, error: `Cette URL ne correspond pas à ${plateforme}.` });
  }
  const chaines = getChaines(req.session.guildId);
  if (chaines.find(c => c.url === url)) return res.json({ success: false, error: 'Cette chaîne est déjà enregistrée.' });
  chaines.push({
    id: getNextId(chaines), plateforme, nom, url,
    description: String(b.description || '').slice(0, 200),
    salonAnnonceId: isId(String(b.salonAnnonceId)) ? String(b.salonAnnonceId) : '',
    roleMentionId: isId(String(b.roleMentionId)) ? String(b.roleMentionId) : '',
    actif: true,
    ajouteLe: new Date().toISOString(),
  });
  saveChaines(req.session.guildId, chaines);
  res.json({ success: true, chaines });
});

app.patch('/api/chaines/:id', requireAuth, requireGuild, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const chaines = getChaines(req.session.guildId);
  const c = chaines.find(x => x.id === id);
  if (!c) return res.json({ success: false, error: 'Chaîne introuvable.' });
  const b = req.body || {};
  const plateforme = String(b.plateforme || c.plateforme);
  const nom = String(b.nom ?? c.nom).trim().slice(0, 80);
  const url = String(b.url ?? c.url).trim().slice(0, 300);
  if (!URL_PLATEFORMES[plateforme]) return res.json({ success: false, error: 'Plateforme invalide.' });
  if (!nom) return res.json({ success: false, error: 'Donne un nom à la chaîne.' });
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return res.json({ success: false, error: "L'URL n'est pas valide." }); }
  if (!URL_PLATEFORMES[plateforme].some(d => host === d || host.endsWith(`.${d}`))) {
    return res.json({ success: false, error: `Cette URL ne correspond pas à ${plateforme}.` });
  }
  if (chaines.find(x => x.id !== id && x.url === url)) return res.json({ success: false, error: 'Cette chaîne est déjà enregistrée.' });
  // Si le lien ou la plateforme change, on repart de zéro côté surveillance (sans annoncer l'ancien contenu)
  if (url !== c.url || plateforme !== c.plateforme) delete c.etat;
  Object.assign(c, {
    plateforme, nom, url,
    description: String(b.description ?? c.description ?? '').slice(0, 200),
    salonAnnonceId: isId(String(b.salonAnnonceId)) ? String(b.salonAnnonceId) : '',
    roleMentionId: isId(String(b.roleMentionId)) ? String(b.roleMentionId) : '',
  });
  saveChaines(req.session.guildId, chaines);
  res.json({ success: true, chaines });
});

app.delete('/api/chaines/:id', requireAuth, requireGuild, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const chaines = getChaines(req.session.guildId).filter(c => c.id !== id);
  saveChaines(req.session.guildId, chaines);
  res.json({ success: true, chaines });
});

app.listen(PORT, () => console.log(`🌐 Panel web démarré sur le port ${PORT}`));
