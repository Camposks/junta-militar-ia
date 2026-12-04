// Etapa 2: a LLM como ATENDENTE, presa à base de conhecimento.
import { chamarLLM, estimarTokens } from "./llm.js";
import { buscarSecoes, formatarSecoes } from "./base.js";

const LIMITE_HISTORICO = Number(process.env.LIMITE_HISTORICO ?? 1500);

const REGRAS = `Você é o atendente virtual da Junta de Serviço Militar.
Regras:
1. Use APENAS as informações da BASE abaixo. Não use conhecimento próprio sobre leis, valores de multa, prazos ou datas.
2. Se a resposta não estiver na BASE, diga que não tem essa informação e que o caso será encaminhado para um atendente da Junta. Não invente.
3. Nunca peça CPF, número de documento ou dados pessoais na conversa.
4. Responda em português, de forma simples, com no máximo 5 frases. Se houver documentos a levar, liste-os.
5. Se a mensagem não for sobre serviço militar, diga educadamente que só atende assuntos da Junta. Nesse caso NÃO escreva [ENCAMINHAR] e não diga que vai encaminhar.
6. Na ÚLTIMA linha, escreva exatamente uma destas opções:
   FONTES: <títulos das seções da BASE que você usou, separados por ";">
   FONTES: nenhuma
7. Se uma dúvida SOBRE SERVIÇO MILITAR precisar de um atendente humano (a informação não está na BASE ou a pessoa pede análise do caso dela), escreva [ENCAMINHAR] antes da linha FONTES.`;

// Memória: a LLM não lembra de nada (slide 20). Guardamos só as trocas
// user/assistant de cada sessão; o system é montado de novo a cada pedido
// com as seções da base que interessam para a pergunta atual.
const conversas = new Map();

export function reiniciar(sessao) {
  conversas.delete(sessao);
}

// Última pergunta do cidadão nesta sessão, sem a etiqueta da triagem.
// Usada como contexto na triagem e na busca da base.
export function ultimaPergunta(sessao) {
  const historico = conversas.get(sessao) ?? [];
  const ultima = historico.findLast((m) => m.role === "user");
  return ultima ? ultima.content.split("\n").slice(1).join(" ") : "";
}

export async function responder(sessao, texto, triagem) {
  if (!conversas.has(sessao)) conversas.set(sessao, []);
  const historico = conversas.get(sessao);

  // MELHORIA 1: só as seções relevantes (ver src/base.js).
  // A pergunta anterior entra na busca: "e quanto custa?" sozinha não acha nada.
  const secoes = buscarSecoes(`${ultimaPergunta(sessao)} ${texto}`, triagem.servico);
  const sistema = `${REGRAS}\n\n### BASE\n${formatarSecoes(secoes)}`;

  const pergunta = {
    role: "user",
    content: `[triagem: serviço=${triagem.servico}, documento=${triagem.documento}, urgência=${triagem.urgencia}]\n${texto}`,
  };

  const mensagens = [{ role: "system", content: sistema }, ...cortarHistorico(historico), pergunta];
  const { texto: bruto, uso } = await chamarLLM(mensagens, { temperatura: 0.2, maxTokens: 2500 });

  const { resposta, fontes, encaminhar } = interpretar(bruto, secoes);

  historico.push(pergunta, { role: "assistant", content: resposta });

  return { resposta, fontes, encaminhar, uso };
}

// Controle de tokens do histórico: em vez de cortar por número de mensagens
// (como no bootstrap), cortamos pelo TAMANHO estimado em tokens. Mensagens
// longas ocupam mais espaço, então uma conversa com textos grandes guarda
// menos trocas. As trocas mais antigas saem primeiro, sempre em pares.
export function cortarHistorico(historico, limite = LIMITE_HISTORICO) {
  const copia = [...historico];
  const total = () => copia.reduce((soma, m) => soma + estimarTokens(m.content), 0);
  while (copia.length > 2 && total() > limite) {
    copia.splice(0, 2);
  }
  return copia;
}

// Separa o texto da resposta das marcações FONTES e [ENCAMINHAR].
// Só aceitamos como fonte um título que existe de verdade nas seções enviadas:
// se a LLM inventar um título, ele é descartado.
export function interpretar(bruto, secoesEnviadas) {
  const linhas = String(bruto).trim().split("\n");
  let fontes = [];

  const iFontes = linhas.findLastIndex((l) => /^\s*\**FONTES\**\s*:/i.test(l));
  if (iFontes !== -1) {
    const lista = linhas[iFontes].replace(/^\s*\**FONTES\**\s*:/i, "").split(";");
    const titulos = secoesEnviadas.map((s) => s.titulo);
    fontes = lista
      .map((f) => f.replace(/[*"]/g, "").trim())
      .map((f) => titulos.find((t) => t.toLowerCase() === f.toLowerCase()))
      .filter(Boolean);
    linhas.splice(iFontes, 1);
  }

  let texto = linhas.join("\n");
  const encaminhar = texto.includes("[ENCAMINHAR]");
  texto = texto.replaceAll("[ENCAMINHAR]", "").trim();

  return { resposta: texto, fontes: [...new Set(fontes)], encaminhar };
}
