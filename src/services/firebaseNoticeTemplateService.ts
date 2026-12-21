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
 * A imagem do modelo é a CÓPIA PRÓPRIA dele: no salvamento, o editor
 * envia o arquivo que a operadora escolheu para o caminho exclusivo
 * `users/{userId}/whatsapp-notices/templates/{templateId}.webp`
 * (`uploadNoticeTemplateImage` no serviço de Storage) e o documento
 * guarda a URL e esse caminho. Nenhum OUTRO modelo usa esse caminho —
 * excluir o modelo apaga o documento e o objeto dele, sem consultar
 * mais ninguém. (Até 2026-12-21 os modelos compartilhavam o objeto
 * deduplicado por hash do upload avulso, o que exigia um registro
 * transacional de referências para coordenar a limpeza; o Caio achou a
 * máquina desproporcional e aprovou a simplificação: cópia própria por
 * modelo.)
 *
 * Entre montar a imagem no editor e o salvamento, nada pode apagá-la:
 * ela só nasce no salvamento. Resta UMA janela, na RECRIAÇÃO com o
 * mesmo nome (achado do revisor interno no PR #402): o salvamento sobe
 * a cópia para o caminho determinístico ANTES da transação de criação,
 * e a exclusão do modelo anterior de mesmo nome — mesmo ID, mesmo
 * caminho — fechando nesse meio apaga documento e objeto; a transação
 * então grava o modelo novo apontando para o objeto removido. Quem
 * fecha a janela é o componente, com a REVALIDAÇÃO PÓS-CRIAÇÃO: criado
 * o modelo com imagem, ele confere se o objeto ainda existe e, se
 * sumiu, reenvia a cópia a partir do arquivo retido no editor; se o
 * reparo for impossível, remove o modelo recém-criado e mostra um erro
 * acionável — nunca deixa um modelo apontando para o vazio em silêncio
 * (ver handleSaveTemplate na seção de avisos).
 */

import {
  collection,
  deleteDoc,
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

function mapTemplateDoc(id: string, data: Record<string, unknown> | undefined): SavedOrderNoticeTemplate {
  const imageUrl = typeof data?.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null;
  const imagePath = typeof data?.imagePath === 'string' && data.imagePath ? data.imagePath : null;
  const createdAtRaw = data?.createdAt as { toDate?: () => Date } | string | null | undefined;
  return {
    id,
    name: typeof data?.name === 'string' ? data.name : '',
    text: typeof data?.text === 'string' ? data.text : '',
    image: imageUrl && imagePath ? { url: imageUrl, path: imagePath } : null,
    createdAt:
      createdAtRaw && typeof createdAtRaw === 'object' && typeof createdAtRaw.toDate === 'function'
        ? createdAtRaw.toDate().toISOString()
        : typeof createdAtRaw === 'string'
          ? createdAtRaw
          : null,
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
   * do Caio, 2026-12-21). Como o caminho do objeto é exclusivo do
   * modelo (`.../whatsapp-notices/templates/{templateId}.webp`, guardado
   * no próprio documento), apagar não consulta nenhum outro modelo e
   * não pode atingir a imagem de mais ninguém — outro modelo criado a
   * partir da mesma imagem-fonte tem a cópia dele, intacta.
   *
   * Semântica de falha: a exclusão do MODELO é a fonte da verdade. O
   * documento é apagado primeiro; se a remoção do objeto falhar, ela
   * fica só registrada em log e a exclusão NÃO é desfeita (ressuscitar
   * o modelo por causa do bucket surpreenderia a operadora; um objeto
   * órfão num caminho que ninguém mais referencia é inofensivo).
   * Excluir um modelo que já não existe resolve sem fazer nada —
   * duas abas excluindo o mesmo modelo ao mesmo tempo terminam as
   * duas bem.
   */
  async deleteTemplate(userId: string, templateId: string): Promise<void> {
    if (!userId || !templateId) {
      throw new Error('Não foi possível identificar o modelo para excluir.');
    }
    const docRef = doc(db, 'users', userId, 'whatsappNoticeTemplates', templateId);
    const snapshot = await getDoc(docRef);
    if (!snapshot.exists()) return;
    const imagePath = mapTemplateDoc(
      templateId,
      snapshot.data() as Record<string, unknown>,
    ).image?.path ?? null;

    await deleteDoc(docRef);

    if (!imagePath) return;
    try {
      await firebaseStorageService.deleteNoticeTemplateImage(imagePath);
    } catch (error) {
      console.warn('Modelo excluído, mas não foi possível apagar a imagem dele do bucket; o objeto ficou órfão no caminho exclusivo do modelo.', error);
    }
  }
}

export const firebaseNoticeTemplateService = new FirebaseNoticeTemplateService();
