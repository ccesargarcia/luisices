/**
 * Firebase Notice Template Service
 *
 * Modelos salvos de avisos de WhatsApp do pedido (nome + texto + imagem
 * opcional), por dono de tenant. Vivem na subcoleção
 * `users/{userId}/whatsappNoticeTemplates` — o mesmo padrão de escopo
 * por usuário de `users/{userId}/settings/profile` e da pasta de imagens
 * dos avisos no Storage (`users/{userId}/whatsapp-notices/{sha256}.webp`,
 * de onde a imagem do modelo vem: é sempre a imagem ENVIADA pelo upload
 * do Personalizado, nunca a arte oficial do menu).
 *
 * As regras do Firestore dessa subcoleção espelham o modelo de
 * permissões da pasta de imagens (módulo `orders`): dono com a permissão
 * granular, admin ou funcionário do tenant com a permissão. Modelo NÃO é
 * editado no lugar (update negado nas regras por decisão de produto):
 * cria-se outro ou exclui e recria.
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
  getSavedOrderNoticeDuplicateNameError,
  normalizeSavedOrderNoticeName,
  savedOrderNoticeTemplateIdForName,
  sortSavedOrderNoticeTemplates,
  validateSavedOrderNoticeTemplateInput,
  type OrderNoticeUploadedImage,
} from '../app/utils/whatsappNotices';

export interface CreateSavedOrderNoticeTemplateInput {
  name: string;
  text: string;
  image?: OrderNoticeUploadedImage | null;
}

function templatesCollection(userId: string) {
  return collection(db, 'users', userId, 'whatsappNoticeTemplates');
}

function mapTemplateDoc(id: string, data: Record<string, unknown> | undefined): SavedOrderNoticeTemplate {
  const imageUrl = typeof data?.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null;
  const imageHash = typeof data?.imageHash === 'string' && data.imageHash ? data.imageHash : null;
  const createdAtRaw = data?.createdAt as { toDate?: () => Date } | string | null | undefined;
  return {
    id,
    name: typeof data?.name === 'string' ? data.name : '',
    text: typeof data?.text === 'string' ? data.text : '',
    image: imageUrl && imageHash ? { url: imageUrl, hash: imageHash } : null,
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
   * duplicado (comparação sem caixa) contra a lista ATUAL do dono — a
   * mesma checagem que o componente faz para feedback imediato, repetida
   * aqui para nenhum outro caminho gravar duplicado.
   *
   * A unicidade é ATÔMICA (correção do Codex no PR #402): listar-e-checar
   * sozinho tem corrida — duas abas salvando o mesmo nome ao mesmo tempo
   * passariam as duas pela lista. Por isso o documento nasce com o ID
   * DETERMINÍSTICO derivado do nome (`savedOrderNoticeTemplateIdForName`)
   * e a gravação é uma transação que lê esse ID e só grava se ele ainda
   * não existir: a segunda criação simultânea enxerga o documento da
   * primeira e falha com a MESMA mensagem de duplicado. (Nas regras, o
   * `update` negado reforça o desenho: nem um `setDoc` direto sobre o ID
   * existente passa.)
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
    const image = input.image?.url && input.image?.hash ? input.image : null;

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
      imageHash: image?.hash ?? null,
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
   * Exclui o modelo salvo E a imagem dele no bucket — com a guarda de
   * referência que o endereçamento por hash exige (decisão do Caio,
   * 2026-12-21, que substitui a regra antiga de nunca apagar o objeto):
   * como o objeto é nomeado pelo SHA-256 do conteúdo, OUTRO modelo do
   * mesmo dono pode apontar para o mesmo hash; o objeto só é apagado
   * quando nenhum modelo restante o usa.
   *
   * Semântica de falha: a exclusão do MODELO é a fonte da verdade. Se a
   * limpeza do bucket não puder ser provada ou falhar (lista ilegível,
   * erro do Storage), o modelo continua excluído e o problema fica só
   * registrado em log — um objeto órfão é inofensivo (pode até ser
   * reaproveitado por um upload futuro da mesma imagem), enquanto
   * ressuscitar o modelo por causa do bucket surpreenderia a operadora.
   */
  async deleteTemplate(userId: string, templateId: string): Promise<void> {
    if (!userId || !templateId) {
      throw new Error('Não foi possível identificar o modelo para excluir.');
    }
    const docRef = doc(db, 'users', userId, 'whatsappNoticeTemplates', templateId);
    // Lê ANTES de apagar: o hash da imagem a limpar sai do documento.
    const snapshot = await getDoc(docRef);
    const imageHash = snapshot.exists()
      ? mapTemplateDoc(templateId, snapshot.data() as Record<string, unknown>).image?.hash ?? null
      : null;

    await deleteDoc(docRef);
    if (!imageHash) return;

    let stillReferenced = true;
    try {
      const remaining = await this.listTemplates(userId);
      stillReferenced = remaining.some((template) => template.image?.hash === imageHash);
    } catch (error) {
      // Sem a lista, não dá para PROVAR que o objeto ficou órfão: ele é
      // mantido (a guarda falha para o lado seguro) e o caso é registrado.
      console.warn('Modelo excluído, mas não foi possível conferir se a imagem dele ainda é usada por outro modelo; o objeto foi mantido no bucket.', error);
      return;
    }
    if (stillReferenced) return;

    try {
      await firebaseStorageService.deleteNoticeCustomImage(userId, imageHash);
    } catch (error) {
      console.warn('Modelo excluído, mas não foi possível apagar a imagem dele do bucket; o objeto ficou órfão e pode ser reaproveitado por um envio futuro da mesma imagem.', error);
    }
  }
}

export const firebaseNoticeTemplateService = new FirebaseNoticeTemplateService();
