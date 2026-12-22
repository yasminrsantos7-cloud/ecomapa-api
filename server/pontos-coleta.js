function normalizarEndereco(endereco) {
  return endereco
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(?:avenida|av)\b\.?/g, ' avenida ')
    .replace(/\b(?:rua|r)\b\.?/g, ' rua ')
    .replace(/\b(?:praca|pc|pca)\b\.?/g, ' praca ')
    .replace(/\b(?:travessa|tv)\b\.?/g, ' travessa ')
    .replace(/\b(?:estrada|est)\b\.?/g, ' estrada ')
    .replace(/\b(?:rodovia|rod)\b\.?/g, ' rodovia ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function distanciaEmKm(latitudeOrigem, longitudeOrigem, ponto) {
  const radians = (graus) => (graus * Math.PI) / 180;
  const latitudeDelta = radians(ponto.lat - latitudeOrigem);
  const longitudeDelta = radians(ponto.lng - longitudeOrigem);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(latitudeOrigem)) *
      Math.cos(radians(ponto.lat)) *
      Math.sin(longitudeDelta / 2) ** 2;

  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function agruparPontosPorEndereco(pontos, latitude, longitude) {
  const grupos = new Map();

  pontos.forEach((ponto) => {
    const chaveEndereco = normalizarEndereco(ponto.endereco);
    const chave = chaveEndereco || `ponto-${ponto.id}`;
    const grupo = grupos.get(chave) ?? {
      nome: ponto.nome.replace(/\s+\d+$/, ''),
      endereco: ponto.endereco,
      categoriasAceitas: new Set(),
      distanciaKm: Number.POSITIVE_INFINITY,
    };

    ponto.categoriasAceitas.forEach((categoria) => grupo.categoriasAceitas.add(categoria));
    grupo.distanciaKm = Math.min(grupo.distanciaKm, distanciaEmKm(latitude, longitude, ponto));
    if (ponto.nome.length < grupo.nome.length) {
      grupo.nome = ponto.nome.replace(/\s+\d+$/, '');
    }

    grupos.set(chave, grupo);
  });

  return [...grupos.values()]
    .filter((ponto) => ponto.distanciaKm <= 50)
    .map((ponto) => ({
      nome: ponto.nome,
      endereco: ponto.endereco,
      categoriasAceitas: [...ponto.categoriasAceitas],
      distanciaKm: Number(ponto.distanciaKm.toFixed(1)),
    }))
    .sort((a, b) => a.distanciaKm - b.distanciaKm);
}

module.exports = { agruparPontosPorEndereco, normalizarEndereco };
