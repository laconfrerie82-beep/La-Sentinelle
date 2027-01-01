// Message de bienvenue (utilisé à l'arrivée ou après la validation du règlement)
const { getConfig, getEmbed, buildEmbed } = require('./utils');
const carte = require('./carteMsg');

async function envoyerBienvenue(member) {
  const config = getConfig(member.guild.id);
  const bv = config.bienvenue;
  if (!bv.actif || !bv.salonId) return;
  const salon = member.guild.channels.cache.get(bv.salonId);
  if (!salon) return;

  const count = member.guild.memberCount;
  const msg = bv.message
    .replace('{user}', bv.mention ? `<@${member.id}>` : member.user.username)
    .replace('{count}', count)
    .replace('{serveur}', member.guild.name);

  if (bv.embed) {
    const embedConfig = getEmbed(member.guild.id, 'bienvenue');
    const vars = {
      serveur: member.guild.name,
      message: msg,
      count: count,
      userId: member.id,
      avatarUrl: member.user.displayAvatarURL({ dynamic: true }),
      serveurIcon: member.guild.iconURL({ dynamic: true }),
    };
    if (carte.estCarte(embedConfig)) {
      const body = carte.payload(embedConfig, vars, { mention: bv.mention ? `<@${member.id}>` : '', allowed: bv.mention ? { users: [member.id] } : { parse: [] } });
      if (body) { await carte.envoyer(salon, body); return suite(member, bv); }
    }
    const embed = buildEmbed(embedConfig, vars);
    await salon.send({ content: bv.mention ? `<@${member.id}>` : null, embeds: [embed] });
  } else {
    await salon.send(msg);
  }

  await suite(member, bv);
}

async function suite(member, bv) {
  if (bv.mp) {
    try { await member.send(`👋 Bienvenue sur **${member.guild.name}** !`); } catch {}
  }
}

module.exports = { envoyerBienvenue };
