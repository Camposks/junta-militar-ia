// MELHORIA 1: busca de seções relevantes na base (um "RAG" simples, sem banco vetorial).
//
// O bootstrap mandava a base INTEIRA em todo pedido. Aqui a base é dividida em
// seções ("## Título") e só as mais parecidas com a pergunta vão para a LLM.
// Vantagens:
//   - menos tokens de entrada por pedido (controle de tokens);
//   - menos texto irrelevante, então menos chance de a LLM misturar assuntos;
//   - sabemos QUAIS seções foram usadas e mostramos isso como "fonte" na tela.
import { readFile } from "node:fs/promises";

const bruto = await readFile(new URL("../dados/faq.md", import.meta.url), "utf8");

// Palavras que aparecem em quase tudo e não ajudam a escolher a seção.
const IRRELEVANTES = new Set(
  "a o e de do da dos das em no na nos nas um uma para por com que se eu meu minha meus minhas tem ter foi sou estou como qual quais quando onde sobre ao aos ou nao sim mais ja isso esse essa preciso quero posso".split(" ")
);

// Tira acentos e pontuação para "alistamento" e "Alistámento" baterem.
export function normalizar(texto) {
  return String(texto)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ");
}

function palavras(texto) {
  return normalizar(texto)
    .split(/\s+/)
    .filter((p) => p.length > 2 && !IRRELEVANTES.has(p))
    // "radical" grosseiro: "certificados", "certificado", "alisto" e "alistar" viram a mesma raiz
    .map((p) => p.slice(0, 5));
}

// Transforma o markdown em [{ titulo, servicos, texto, termos }]
export const SECOES = bruto
  .split(/^## /m)
  .slice(1) // o que vem antes do primeiro "## " é só a introdução do arquivo
  .map((bloco) => {
    const linhas = bloco.trim().split("\n");
    const titulo = linhas[0].trim();
    const linhaServicos = linhas.find((l) => l.startsWith("servicos:")) ?? "";
    const servicos = linhaServicos.replace("servicos:", "").split(",").map((s) => s.trim());
    const corpo = linhas.slice(1).filter((l) => !l.startsWith("servicos:")).join("\n").trim();
    return { titulo, servicos, texto: corpo, termos: new Set(palavras(titulo + " " + corpo)) };
  });

// Pontua cada seção: +5 se a seção é da mesma categoria da triagem,
// +1 por palavra da pergunta que aparece na seção (+1 extra se aparece no título).
export function buscarSecoes(pergunta, servico, limite = 3) {
  const termosPergunta = new Set(palavras(pergunta));

  const pontuadas = SECOES.map((secao) => {
    let pontos = secao.servicos.includes(servico) ? 5 : 0;
    const termosTitulo = new Set(palavras(secao.titulo));
    for (const termo of termosPergunta) {
      if (secao.termos.has(termo)) pontos += 1;
      if (termosTitulo.has(termo)) pontos += 1;
    }
    return { secao, pontos };
  });

  const escolhidas = pontuadas
    .filter((p) => p.pontos > 0)
    .sort((a, b) => b.pontos - a.pontos)
    .slice(0, limite)
    .map((p) => p.secao);

  // A seção de atendimento (endereço/horário) vai sempre junto: quase toda
  // resposta termina com "procure a Junta", então a LLM precisa desses dados.
  const atendimento = SECOES.find((s) => s.titulo.startsWith("Atendimento"));
  if (atendimento && !escolhidas.includes(atendimento)) escolhidas.push(atendimento);

  return escolhidas;
}

// Monta o texto que vai dentro do prompt, com o título de cada seção.
export function formatarSecoes(secoes) {
  return secoes.map((s) => `### ${s.titulo}\n${s.texto}`).join("\n\n");
}
