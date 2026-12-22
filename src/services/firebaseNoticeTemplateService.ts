/**
 * Firebase Notice Template Service
 *
 * Modelos salvos de avisos de WhatsApp do pedido (nome + texto + imagem
 * opcional), por dono de tenant. Vivem na subcoleção
 * `users/{userId}/whatsappNoticeTemplates` — o mesmo padrão de escopo
 * por usuário de `users/{userId}/settings/profile`.
 *
 * As regras do Firestore dessa subcoleção espelham o modelo de
 * permissões da pasta de imagens dos avisos no Storage (módulo
 * `orders`): dono com a permissão granular, admin ou funcionário do
 * tenant com a permissão. Modelo NÃO é editado no lugar (update negado
 * nas regras por decisão de produto): cria-se outro ou exclui e recria.
 *
 * A imagem do modelo é a CÓPIA PRÓPRIA da tentativa que o criou: no
 * salvamento, o editor envia o arquivo que a operadora escolheu para
 * um caminho único por tentativa,
 * `users/{userId}/whatsapp-notices/templates/{templateId}-{sufixo}.webp`
 * (`uploadNoticeTemplateImage` no serviço de Storage), e o documento
 * guarda a URL e esse caminho. Nenhuma outra operação referencia esse
 * caminho — excluir o modelo apaga o documento e o objeto guardado
 * nele, sem consultar mais ninguém, e uma exclusão antiga pausada no
 * meio do caminho não alcança a cópia de uma recriação posterior do
 * mesmo nome. A exclusão do DOCUMENTO é transacional e condicionada
 * à versão EXIBIDA (testemunha `imagePath` + `createdAt` + `text` da
 * versão que a operadora viu e confirmou, passada por quem chama):
 * como o ID é determinístico pelo nome, uma exclusão da encarnação
 * antiga não apaga a encarnação recriada sob o mesmo ID — ela é
 * descartada em silêncio, sem tocar objeto nenhum (ver
 * `deleteTemplate`). (Até 2026-12-21 os modelos compartilhavam o objeto
 * deduplicado por hash do upload avulso, o que exigia um registro
 * transacional de referências para coordenar a limpeza; o Caio achou a
 * máquina desproporcional e aprovou a simplificação: cópia própria por
 * modelo. A rodada seguinte trocou o caminho determinístico por nome
 * pelo caminho único por tentativa e removeu a sonda/reparo
 * pós-criação que o caminho determinístico exigia.)
 *
 * Se a transação de criação rejeitar a tentativa depois do upload
 * (duplicado ou falha), quem chamou apaga a cópia recém-subida em
 * melhor esforço — o caminho é só dela e nenhum documento o
 * referencia; se essa limpeza falhar, o objeto fica órfão e
 * inofensivo (ver handleSaveTemplate na seção de avisos).
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { firebaseStorageService } from './firebaseStorageService';
import {
  SavedOrderNoticeTemplate,
  SavedOrderNoticeTemplateImage,
  getSavedOrderNoticeDuplicateNameError,
  normalizeSavedOrderNoticeName,
  savedOrderNoticeTemplateIdForName,
  sortSavedOrderNoticeTemplates,
  validateSavedOrderNoticeTemplateInput,
} from '../app/utils/whatsappNotices';

export interface CreateSavedOrderNoticeTemplateInput {
  name: string;
  text: string;
  /**
   * A cópia própria da imagem do modelo, JÁ enviada pelo chamador ao
   * caminho exclusivo do modelo (URL + caminho do objeto). Sem imagem,
   * null — o texto é obrigatório nesse caso (regra do envio).
   */
  image?: SavedOrderNoticeTemplateImage | null;
}

function templatesCollection(userId: string) {
  return collection(db, 'users', userId, 'whatsappNoticeTemplates');
}

/**
 * Testemunha de versão de um documento de modelo: os campos que
 * identificam AQUELA encarnação do documento, e só ela. Como o ID é
 * determinístico pelo nome, excluir e recriar "Natal" produz OUTRO
 * documento sob o MESMO ID — o ID sozinho não diz qual encarnação é.
 * A testemunha mínima e robusta é:
 *
 * - `imagePath`: o caminho da cópia traz o sufixo aleatório da
 *   tentativa que a subiu — duas encarnações com imagem NUNCA têm o
 *   mesmo caminho, nem criadas no mesmo instante;
 * - `createdAt`: o carimbo do servidor daquela criação — distingue as
 *   encarnações sem imagem (imagePath nulo nas duas);
 * - `text`: o conteúdo que a operadora viu ao confirmar; uma
 *   recriação com texto diferente é outro modelo em tudo que importa,
 *   e o campo cobre até a colisão teórica de carimbos na mesma
 *   resolução de milissegundo.
 *
 * (`name` não entra: o ID deriva dele, então é idêntico por
 * construção; `imageUrl` é redundante com `imagePath` — nascem juntos
 * na mesma tentativa.)
 */
interface SavedNoticeTemplateVersionWitness {
  imagePath: string | null;
  text: string;
  /**
   * Carimbo de criação na forma CANÔNICA EXIBIDA: a mesma string que
   * `mapTemplateDoc` expõe no modelo (o ISO do Timestamp resolvido, a
   * string crua quando o documento a guarda como string, ou null). É
   * nessa forma — comum à lista exibida e ao documento relido na
   * transação — que as duas testemunhas se comparam.
   */
  createdAt: string | null;
}

/** Forma canônica exibida do carimbo de criação, venha ele como
 * Timestamp resolvido, como string (documentos que o guardam
 * serializado) ou ausente. */
function createdAtCanonicalForm(raw: unknown): string | null {
  if (raw && typeof raw === 'object') {
    const timestamp = raw as { toDate?: unknown; toMillis?: unknown };
    if (typeof timestamp.toDate === 'function') {
      return (timestamp.toDate as () => Date).call(raw).toISOString();
    }
    if (typeof timestamp.toMillis === 'function') {
      return new Date((timestamp.toMillis as () => number).call(raw)).toISOString();
    }
    return null;
  }
  return typeof raw === 'string' ? raw : null;
}

function savedNoticeTemplateVersionWitness(
  data: Record<string, unknown> | undefined,
): SavedNoticeTemplateVersionWitness {
  return {
    imagePath: typeof data?.imagePath === 'string' && data.imagePath ? data.imagePath : null,
    text: typeof data?.text === 'string' ? data.text : '',
    createdAt: createdAtCanonicalForm(data?.createdAt),
  };
}

/**
 * Testemunha da versão EXIBIDA de um modelo — a que a lista carregou
 * e a confirmação de exclusão mostrou. Nasce do modelo exibido (o
 * objeto que `listTemplates` devolveu), NUNCA de uma leitura nova:
 * entre a exibição e a confirmação, outra aba pode ter excluído a
 * versão exibida e recriado o modelo sob o mesmo ID, e é a versão
 * EXIBIDA que a operadora mandou excluir — uma testemunha lida na
 * hora da exclusão descreveria a recriação que ela nunca viu.
 */
function savedNoticeTemplateDisplayedVersionWitness(
  template: SavedOrderNoticeTemplate,
): SavedNoticeTemplateVersionWitness {
  return {
    imagePath: template.image?.path ?? null,
    text: typeof template.text === 'string' ? template.text : '',
    createdAt: template.createdAt ?? null,
  };
}

function isSameSavedNoticeTemplateVersion(
  a: SavedNoticeTemplateVersionWitness,
  b: SavedNoticeTemplateVersionWitness,
): boolean {
  return a.imagePath === b.imagePath && a.text === b.text && a.createdAt === b.createdAt;
}

function mapTemplateDoc(id: string, data: Record<string, unknown> | undefined): SavedOrderNoticeTemplate {
  const imageUrl = typeof data?.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null;
  const imagePath = typeof data?.imagePath === 'string' && data.imagePath ? data.imagePath : null;
  return {
    id,
    name: typeof data?.name === 'string' ? data.name : '',
    text: typeof data?.text === 'string' ? data.text : '',
    image: imageUrl && imagePath ? { url: imageUrl, path: imagePath } : null,
    createdAt: createdAtCanonicalForm(data?.createdAt),
  };
}

export class FirebaseNoticeTemplateService {
  /** Lista os modelos salvos do dono, na ordem estável de exibição (criação). */
  async listTemplates(userId: string): Promise<SavedOrderNoticeTemplate[]> {
    if (!userId) return [];
    const snapshot = await getDocs(templatesCollection(userId));
    const templates = snapshot.docs.map((docSnap) =>
      mapTemplateDoc(docSnap.id, docSnap.data() as Record<string, unknown>),
    );
    return sortSavedOrderNoticeTemplates(templates);
  }

  /**
   * Cria um modelo salvo. Valida nome/texto/imagem e rejeita nome
   * duplicado (comparação sem caixa, com a normalização NFC da
   * identidade) contra a lista ATUAL do dono — a mesma checagem que o
   * componente faz para feedback imediato, repetida aqui para nenhum
   * outro caminho gravar duplicado.
   *
   * A unicidade é ATÔMICA: listar-e-checar sozinho tem corrida — duas
   * abas salvando o mesmo nome ao mesmo tempo passariam as duas pela
   * lista. Por isso o documento nasce com o ID DETERMINÍSTICO derivado
   * do nome (`savedOrderNoticeTemplateIdForName`) e a gravação é uma
   * transação que lê esse ID e só grava se ele ainda não existir: a
   * segunda criação simultânea enxerga o documento da primeira e falha
   * com a MESMA mensagem de duplicado. (Nas regras, o `update` negado
   * reforça o desenho: nem um `setDoc` direto sobre o ID existente
   * passa.)
   */
  async createTemplate(
    userId: string,
    input: CreateSavedOrderNoticeTemplateInput,
  ): Promise<SavedOrderNoticeTemplate> {
    if (!userId) {
      throw new Error('Não foi possível identificar o usuário para salvar o modelo.');
    }
    const name = normalizeSavedOrderNoticeName(input.name);
    const text = typeof input.text === 'string' ? input.text : '';
    const image = input.image?.url && input.image?.path ? input.image : null;

    const validationError = validateSavedOrderNoticeTemplateInput({
      name,
      text,
      hasImage: !!image,
    });
    if (validationError) throw new Error(validationError);

    const existing = await this.listTemplates(userId);
    const duplicateError = getSavedOrderNoticeDuplicateNameError(existing, name);
    if (duplicateError) throw new Error(duplicateError);

    const id = savedOrderNoticeTemplateIdForName(name);
    const docRef = doc(db, 'users', userId, 'whatsappNoticeTemplates', id);
    const data = {
      name,
      text,
      imageUrl: image?.url ?? null,
      imagePath: image?.path ?? null,
      createdAt: serverTimestamp(),
    };
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(docRef);
      if (snapshot.exists()) {
        // Corrida perdida: outro salvamento do mesmo nome chegou primeiro
        // (a lista lida acima estava desatualizada). A mensagem usa o
        // nome GRAVADO, igual à da checagem contra a lista.
        const storedName = snapshot.data()?.name;
        throw new Error(
          getSavedOrderNoticeDuplicateNameError(
            [{ id, name: typeof storedName === 'string' ? storedName : name, text: '', image: null, createdAt: null }],
            name,
          ) ?? `Já existe um modelo chamado "${name}". Escolha outro nome.`,
        );
      }
      transaction.set(docRef, data);
    });

    return { id, name, text, image, createdAt: null };
  }

  /**
   * Exclui o modelo salvo E a cópia da imagem dele no bucket (decisão
   * do Caio, 2026-12-21). Como o caminho do objeto é único da tentativa
   * que criou o modelo
   * (`.../whatsapp-notices/templates/{templateId}-{sufixo}.webp`,
   * guardado no próprio documento), apagar não consulta nenhum outro
   * modelo e não pode atingir a imagem de mais ninguém — outro modelo
   * criado a partir da mesma imagem-fonte tem a cópia dele, intacta,
   * em outro caminho.
   *
   * A exclusão é TRANSACIONAL E CONDICIONADA À VERSÃO EXIBIDA
   * (achado do Codex no PR #402 — o problema ABA do ID
   * determinístico; reforço no PR #404): quem chama passa o modelo
   * EXIBIDO — o objeto que a lista carregou e a confirmação mostrou —
   * e a testemunha de versão nasce DELE, nunca de uma leitura nova
   * deste serviço. Uma leitura nova enxergaria a encarnação ATUAL do
   * documento: se outra aba excluiu a versão exibida e recriou o
   * modelo sob o mesmo ID entre a exibição e a confirmação, a
   * testemunha nasceria da RECRIAÇÃO e a transação apagaria ela e a
   * imagem dela — a operadora excluiria uma versão que nunca viu (a
   * condição anterior só cobria recriações POSTERIORES àquela
   * leitura). Com a testemunha exibida, a transação relê o documento
   * e só apaga se ele ainda for ESSA encarnação; substituído, a
   * exclusão é DESCARTADA EM SILÊNCIO (o alvo dela não existe mais)
   * e nenhum objeto é apagado; a remoção do objeto só acontece
   * quando a transação de fato apagou, mirando o caminho da versão
   * apagada (que é o da testemunha conferida).
   *
   * Caso de borda assumido, no sentido seguro: a cópia local de um
   * modelo recém-criado cuja recarga falhou carrega o `createdAt`
   * ainda nulo do retorno da criação, e ela NÃO casa com o documento
   * já resolvido no servidor — a exclusão dessa exibição é
   * descartada e a recarga seguinte traz a versão com o carimbo,
   * sobre a qual excluir funciona. Nunca se apaga o que não foi
   * exibido; no máximo, exclui-se na segunda tentativa.
   *
   * Semântica de falha: a exclusão do MODELO é a fonte da verdade. O
   * documento é apagado primeiro; se a remoção do objeto falhar, ela
   * fica só registrada em log e a exclusão NÃO é desfeita (ressuscitar
   * o modelo por causa do bucket surpreenderia a operadora; um objeto
   * órfão num caminho que ninguém mais referencia é inofensivo).
   * Excluir um modelo que já não existe resolve sem fazer nada —
   * duas abas excluindo o mesmo modelo ao mesmo tempo terminam as
   * duas bem (a segunda transação relê, não acha a versão e descarta).
   */
  async deleteTemplate(userId: string, displayedTemplate: SavedOrderNoticeTemplate): Promise<void> {
    const templateId = displayedTemplate?.id;
    if (!userId || !templateId) {
      throw new Error('Não foi possível identificar o modelo para excluir.');
    }
    const docRef = doc(db, 'users', userId, 'whatsappNoticeTemplates', templateId);
    const expected = savedNoticeTemplateDisplayedVersionWitness(displayedTemplate);
    // Pré-checagem SÓ de existência — o dado dela NÃO vira testemunha
    // (a testemunha é a da versão exibida, acima): modelo que já não
    // existe resolve sem fazer nada, sem nem abrir a transação.
    const snapshot = await getDoc(docRef);
    if (!snapshot.exists()) return;

    let deleted = false;
    await runTransaction(db, async (transaction) => {
      // A função de atualização pode ser REEXECUTADA pelo SDK sob
      // contenção: o veredito nasce de novo a cada passada e só vale
      // o da passada que de fato comita.
      deleted = false;
      const current = await transaction.get(docRef);
      if (!current.exists()) return;
      if (
        !isSameSavedNoticeTemplateVersion(
          expected,
          savedNoticeTemplateVersionWitness(current.data() as Record<string, unknown>),
        )
      ) {
        return;
      }
      transaction.delete(docRef);
      deleted = true;
    });

    if (!deleted || !expected.imagePath) return;
    try {
      await firebaseStorageService.deleteNoticeTemplateImage(expected.imagePath);
    } catch (error) {
      console.warn('Modelo excluído, mas não foi possível apagar a imagem dele do bucket; o objeto ficou órfão no caminho exclusivo do modelo.', error);
    }
  }
}

export const firebaseNoticeTemplateService = new FirebaseNoticeTemplateService();
