// Tags dans les pseudos : "[TAG] Pseudo" appliqué automatiquement selon les rôles.
const { PermissionFlagsBits } = require('discord.js');
const { getConfig } = require('./utils');

const MAX = 32;
const PAUSE_MS = 400;

const DEFAUT = { actif: false, format: '[{tag}] {pseudo}', regles: [], reappliquer: true, anciens: [] };

function cfgTags(guildId) {
  const c = getConfig(guildId).tags || {};
  return {
    ...DEFAUT, ...c,
    regles: Array.isArray(c.regles) ? c.regles : [],
    anciens: Array.isArray(c.anciens) ? c.anciens : [],
  };
}

// Découpe un format en texte avant / après {pseudo} (le {tag} y reste à remplacer)
function morceaux(format, tag) {
  const i = String(format).indexOf('{pseudo}');
  if (i < 0) return null;
  const pre = format.slice(0, i).split('{tag}').join(tag);
  const suf = format.slice(i + '{pseudo}'.length).split('{tag}').join(tag);
  return { pre, suf };
}

// Toutes les combinaisons (avant, après) connues, actuelles et anciennes
function paires(cfg) {
  const out = [];
  const vu = new Set();
  const add = (format, tag) => {
    const m = morceaux(format, tag);
    if (!m || (!m.pre && !m.suf)) return;
    const k = m.pre + '\u0000' + m.suf;
    if (!vu.has(k)) { vu.add(k); out.push(m); }
  };
  for (const r of cfg.regles) add(cfg.format, r.tag);
  for (const a of cfg.anciens) if (a && a.format && a.tag) add(a.format, a.tag);
  return out;
}

function retirerTag(nom, liste) {
  for (const { pre, suf } of liste) {
    if (nom.length > pre.length + suf.length && nom.startsWith(pre) && nom.endsWith(suf)) {
      return { nom: nom.slice(pre.length, nom.length - suf.length), trouve: true };
    }
  }
  return { nom, trouve: false };
}

function souhaite(member, cfg) {
  for (const r of cfg.regles) {
    if (!r || !r.tag) continue;
    if (r.roleId === 'everyone' || member.roles.cache.has(r.roleId)) return r.tag;
  }
  return null;
}

function tronquer(texte, max) {
  return Array.from(texte).slice(0, Math.max(0, max)).join('').trimEnd();
}

function nomParDefaut(member) {
  return member.user.globalName || member.user.username;
}

// Calcule le pseudo cible. Renvoie { action, nick }
// action : 'modifier' | 'inchange' | 'impossible' | 'ignore'
function calculer(member, cfg, mode = 'appliquer') {
  if (member.user.bot) return { action: 'ignore' };
  const liste = paires(cfg);
  const actuel = member.nickname || null;
  const { nom: baseNick, trouve } = retirerTag(actuel || '', liste);
  const base = actuel ? baseNick : nomParDefaut(member);

  const tag = mode === 'retirer' ? null : souhaite(member, cfg);
  let cible;
  if (tag) {
    const m = morceaux(cfg.format, tag);
    if (!m) return { action: 'ignore' };
    const place = MAX - Array.from(m.pre + m.suf).length;
    if (place < 1) return { action: 'ignore' };
    cible = m.pre + tronquer(base, place) + m.suf;
  } else if (trouve) {
    cible = base === nomParDefaut(member) ? null : base;
  } else {
    return { action: 'ignore' };
  }
  if ((cible || null) === actuel) return { action: 'inchange' };
  if (member.id === member.guild.ownerId || !member.manageable) return { action: 'impossible' };
  return { action: 'modifier', nick: cible };
}

function peutRenommer(guild) {
  const me = guild.members.me;
  return !!me && me.permissions.has(PermissionFlagsBits.ManageNicknames);
}

async function traiterMembre(ancien, membre) {
  try {
    const cfg = cfgTags(membre.guild.id);
    if (!cfg.actif || !cfg.regles.length) return;
    if (ancien && !ancien.partial) {
      const roles = ancien.roles.cache.size !== membre.roles.cache.size
        || [...membre.roles.cache.keys()].some(id => !ancien.roles.cache.has(id));
      const pseudo = ancien.nickname !== membre.nickname;
      if (!roles && !(pseudo && cfg.reappliquer)) return;
    }
    if (!peutRenommer(membre.guild)) return;
    const r = calculer(membre, cfg);
    if (r.action === 'modifier') await membre.setNickname(r.nick, 'Tag automatique (La Sentinelle)');
  } catch (err) {
    console.error('Erreur tag pseudo:', err.message);
  }
}

const jobs = new Map();
const dormir = (ms) => new Promise(r => setTimeout(r, ms));

function statut(guildId) {
  return jobs.get(guildId) || { enCours: false, total: 0, fait: 0, modifies: 0, impossibles: 0, erreurs: 0 };
}

// Lance le traitement de tous les membres en arrière-plan
async function lancer(guild, mode) {
  const ex = jobs.get(guild.id);
  if (ex && ex.enCours) return { ok: false, error: 'Un traitement est déjà en cours.' };
  if (!peutRenommer(guild)) return { ok: false, error: 'Le bot n\'a pas la permission « Gérer les pseudos ».' };
  const cfg = cfgTags(guild.id);
  if (mode === 'appliquer' && (!cfg.actif || !cfg.regles.length)) {
    return { ok: false, error: 'Active les tags et ajoute au moins une règle (sauvegardée) avant d\'appliquer.' };
  }
  let membres;
  try { membres = await guild.members.fetch(); } catch (e) { return { ok: false, error: 'Impossible de lire la liste des membres.' }; }
  const job = { enCours: true, total: membres.size, fait: 0, modifies: 0, impossibles: 0, erreurs: 0 };
  jobs.set(guild.id, job);
  (async () => {
    for (const m of membres.values()) {
      try {
        const r = calculer(m, cfg, mode);
        if (r.action === 'modifier') { await m.setNickname(r.nick, 'Tag automatique (La Sentinelle)'); job.modifies++; await dormir(PAUSE_MS); }
        else if (r.action === 'impossible') job.impossibles++;
      } catch { job.erreurs++; }
      job.fait++;
    }
    job.enCours = false;
  })();
  return { ok: true };
}

module.exports = { cfgTags, morceaux, paires, souhaite, calculer, traiterMembre, lancer, statut, peutRenommer };
