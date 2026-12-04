// MELHORIA 2: encaminhamento com número de protocolo.
//
// Quando o atendente virtual não resolve (a informação não está na base, ou o
// caso exige atendimento presencial com urgência alta), geramos um protocolo
// e salvamos em dados/protocolos.json. Assim o atendente humano da Junta sabe
// quem procurou, qual serviço, e o resumo que a triagem fez.
import { readFile, writeFile } from "node:fs/promises";

const ARQUIVO = new URL("../dados/protocolos.json", import.meta.url);

// Regra de negócio: quando vale abrir protocolo?
export function precisaProtocolo(triagem, encaminhar) {
  if (triagem.servico === "fora_do_escopo") return false;
  return encaminhar || (triagem.presencial && triagem.urgencia === "alta");
}

export async function listarProtocolos() {
  try {
    return JSON.parse(await readFile(ARQUIVO, "utf8"));
  } catch {
    return []; // arquivo ainda não existe
  }
}

// Fila simples para duas requisições ao mesmo tempo não sobrescreverem o arquivo.
let fila = Promise.resolve();

export function abrirProtocolo(sessao, texto, triagem) {
  const tarefa = fila.then(async () => {
    const lista = await listarProtocolos();
    const ano = new Date().getFullYear();
    const numero = `JSM-${ano}-${String(lista.length + 1).padStart(4, "0")}`;
    const protocolo = {
      numero,
      data: new Date().toISOString(),
      sessao,
      servico: triagem.servico,
      documento: triagem.documento,
      urgencia: triagem.urgencia,
      resumo: triagem.resumo,
      mensagem: texto,
    };
    lista.push(protocolo);
    await writeFile(ARQUIVO, JSON.stringify(lista, null, 2));
    return protocolo;
  });
  fila = tarefa.catch(() => {});
  return tarefa;
}
