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
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  SavedOrderNoticeTemplate,
  getSavedOrderNoticeDuplicateNameError,
  normalizeSavedOrderNoticeName,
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

    const docRef = await addDoc(templatesCollection(userId), {
      name,
      text,
      imageUrl: image?.url ?? null,
      imageHash: image?.hash ?? null,
      createdAt: serverTimestamp(),
    });

    return { id: docRef.id, name, text, image, createdAt: null };
  }

  /** Exclui o modelo salvo (o documento some; a imagem no bucket é reaproveitável por hash e não é apagada). */
  async deleteTemplate(userId: string, templateId: string): Promise<void> {
    if (!userId || !templateId) {
      throw new Error('Não foi possível identificar o modelo para excluir.');
    }
    await deleteDoc(doc(db, 'users', userId, 'whatsappNoticeTemplates', templateId));
  }
}

export const firebaseNoticeTemplateService = new FirebaseNoticeTemplateService();
