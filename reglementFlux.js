// Parcours de validation du règlement : lecture page par page, puis acceptation
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { getConfig } = require('./utils');
const { envoyerBienvenue } = require('./bienvenueMsg');

const PAGE_MAX = 1400;
const lectures = new Map(); // "guildId:userId" -> { debut }
const cle = (g, u) => `${g}:${u}`;
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');

// Découpe le règlement en pages sans couper un paragraphe quand c'est possible
function decouper(texte) {
  const blocs = String(texte || '').replace(/\r/g, '').split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
  const pages = [];
  let cur = '';
  const pousser = () => { if (cur) { pages.push(cur); cur = ''; } };
  for (let b of blocs) {
    while (b.length > PAGE_MAX) { // bloc trop long : coupe sur un saut de ligne ou une espace
      let cut = b.lastIndexOf('\n', PAGE_MAX); if (cut < PAGE_MAX / 2) cut = b.lastIndexOf(' ', PAGE_MAX); if (cut < 1) cut = PAGE_MAX;
      pousser(); pages.push(b.slice(0, cut).trim()); b = b.slice(cut).trim();
    }
    if (cur && (cur.length + b.length + 2) > PAGE_MAX) pousser();
    cur = cur ? `${cur}\n\n${b}` : b;
  }
  pousser();
  return pages.slice(0, 12);
}

function pageMessage(reg, pages, i, couleur = 0x5865f2) {
  const embed = new EmbedBuilder()
    .setColor(couleur)
    .setTitle(`📖 ${reg.titre || 'Règlement du serveur'}`)
    .setDescription(pages[i])
    .setFooter({ text: `Page ${i + 1}/${pages.length} — lis chaque page jusqu'au bout, puis accepte.` });
  const row = new ActionRowBuilder();
  if (pages.length > 1) {
    row.addComponents(
      new ButtonBuilder().setCustomId(`regl:p:${i - 1}`).setLabel('Précédent').setEmoji('◀️').setStyle(ButtonStyle.Secondary).setDisabled(i === 0),
      new ButtonBuilder().setCustomId(`regl:p:${i + 1}`).setLabel('Suivant').setEmoji('▶️').setStyle(ButtonStyle.Primary).setDisabled(i === pages.length - 1),
    );
  }
  if (i === pages.length - 1) {
    row.addComponents(new ButtonBuilder().setCustomId('regl:ok').setLabel("J'ai lu et j'accepte").setEmoji('✅').setStyle(ButtonStyle.Success));
  }
  return { embeds: [embed], components: [row] };
}

// Donne l'accès (rôle membre), retire le rôle temporaire, envoie la bienvenue si elle est prévue après validation
async function accorderAcces(member) {
  const config = getConfig(member.guild.id);
  const reg = config.reglement || {};
  if (!reg.roleAcceptationId) return { ok: false, raison: "Aucun rôle n'est configuré pour la validation du règlement." };
  const role = member.guild.roles.cache.get(reg.roleAcceptationId);
  if (!role) return { ok: false, raison: 'Le rôle de validation est introuvable.' };
  if (member.roles.cache.has(role.id)) return { ok: true, deja: true };
  try {
    await member.roles.add(role, 'Règlement accepté');
    if (reg.roleNonValideId && member.roles.cache.has(reg.roleNonValideId)) {
      await member.roles.remove(reg.roleNonValideId, 'Règlement accepté').catch(() => {});
    }
  } catch (err) {
    console.error('Validation règlement : rôle impossible à donner:', err.message);
    return { ok: false, raison: 'Je ne peux pas te donner le rôle (permissions du bot ou rôle placé trop haut). Préviens un modérateur.' };
  }
  if ((config.bienvenue.moment || 'arrivee') === 'validation') {
    try { await envoyerBienvenue(member); } catch (err) { console.error('Bienvenue impossible:', err.message); }
  }
  return { ok: true };
}

async function traiter(interaction) {
  const id = interaction.customId || '';
  if (!id.startsWith('regl:') || !interaction.guild) return false;
  const config = getConfig(interaction.guild.id);
  const reg = config.reglement || {};
  const pages = decouper(reg.contenu);
  const member = interaction.member;
  const privé = { ephemeral: true };

  if (interaction.isButton()) {
    if (!pages.length) { await interaction.reply({ content: "Le règlement n'est pas encore rédigé. Préviens un modérateur.", ...privé }); return true; }
    if (member.roles.cache.has(reg.roleAcceptationId)) { await interaction.reply({ content: '✅ Tu as déjà accepté le règlement. Bienvenue !', ...privé }); return true; }

    if (id === 'regl:lire') {
      lectures.set(cle(interaction.guild.id, interaction.user.id), { debut: Date.now() });
      await interaction.reply({ ...pageMessage(reg, pages, 0), ...privé });
      return true;
    }
    const m = /^regl:p:(\d+)$/.exec(id);
    if (m) {
      const i = Math.min(Math.max(parseInt(m[1], 10), 0), pages.length - 1);
      if (!lectures.has(cle(interaction.guild.id, interaction.user.id))) lectures.set(cle(interaction.guild.id, interaction.user.id), { debut: Date.now() });
      await interaction.update(pageMessage(reg, pages, i));
      return true;
    }
    if (id === 'regl:ok') {
      const l = lectures.get(cle(interaction.guild.id, interaction.user.id)) || { debut: Date.now() };
      lectures.set(cle(interaction.guild.id, interaction.user.id), l);
      const min = Math.min(Math.max(parseInt(reg.lectureMinSecondes, 10) || 0, 0), 120);
      const reste = Math.ceil((l.debut + min * 1000 - Date.now()) / 1000);
      if (reste > 0) { await interaction.reply({ content: `⏳ Prends le temps de lire le règlement : réessaie dans ${reste} seconde(s).`, ...privé }); return true; }
      if (reg.motCle && String(reg.motCle).trim()) {
        const modal = new ModalBuilder().setCustomId('regl:quiz').setTitle('Une dernière vérification')
          .addComponents(new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('mot').setLabel('Mot-clé indiqué dans le règlement').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(60),
          ));
        await interaction.showModal(modal);
        return true;
      }
      await interaction.deferUpdate();
      const r = await accorderAcces(member);
      lectures.delete(cle(interaction.guild.id, interaction.user.id));
      const msg = r.ok ? '🎉 Règlement accepté, bienvenue ! Tu as maintenant accès au serveur.' : `❌ ${r.raison}`;
      await interaction.editReply({ content: msg, embeds: [], components: [] });
      return true;
    }
  }

  if (interaction.isModalSubmit() && id === 'regl:quiz') {
    const saisi = interaction.fields.getTextInputValue('mot');
    if (norm(saisi) !== norm(reg.motCle)) {
      await interaction.reply({ content: "❌ Ce n'est pas le bon mot-clé. Relis le règlement attentivement, il y est indiqué.", ...privé });
      return true;
    }
    await interaction.deferReply(privé);
    const r = await accorderAcces(member);
    lectures.delete(cle(interaction.guild.id, interaction.user.id));
    await interaction.editReply(r.ok ? '🎉 Règlement accepté, bienvenue ! Tu as maintenant accès au serveur.' : `❌ ${r.raison}`);
    return true;
  }
  return false;
}

module.exports = { decouper, pageMessage, accorderAcces, traiter, norm };
