import { useEffect, useMemo, useRef, useState } from 'react';
import { firebaseWhatsAppService } from '../../services/firebaseWhatsAppService';
import { Customer, WhatsAppConversation } from '../types';
import { normalizePhoneForWhatsApp } from '../utils/whatsapp';
import {
  createForeignChatOwnershipMarker,
  getWhatsAppMissingDocResolutionViewerKey,
  resolveWhatsAppChatDocStateOnSubscriptionError,
  shouldInvalidateWhatsAppMissingDocResolutions,
  WhatsAppConversationViewer,
} from '../utils/whatsappConversationAccess';

const OWNERSHIP_BATCH_LIMIT = 100;

/**
 * Fonte dedicada dos documentos FALTANTES da lista (achado P2 do
 * Codex no PR de release #447): a assinatura da lista tem
 * `limit(100)` — a conversa registrada fora dos 100 não chega em
 * `conversations`, e o merge, sem outra fonte, sintetizava a linha
 * com o dono do CLIENTE casado pelo telefone (que pode ser de outro
 * parceiro): a sidebar mostrava conversa de parceiro em "Minhas"
 * sem o selo, enquanto a conversa aberta selava certo pelo
 * documento. Aqui a página assina, pela mesma fonte dedicada da
 * conversa aberta (`subscribeConversation`), o documento de cada
 * telefone de cliente que NÃO está na lista recebida, e injeta o
 * resultado tri-estado no merge (`resolvedChatDocs`): documento
 * existente decide pelo dono gravado; resolvido-ausente sintetiza
 * do cliente; não resolvido não presume dono (fail-safe). As
 * assinaturas vivem enquanto o telefone seguir faltante: se a
 * conversa entra na lista, a assinatura cai e quem manda é a lista;
 * se o documento nasce (ensure/1ª mensagem), a linha se corrige
 * sozinha pelo snapshot.
 *
 * Extraído da página `WhatsAppChat` para unidade testável (a página
 * inteira não monta no Vitest — dívida registrada no
 * `revisor-rigido.md`): o hook é a reconciliação completa
 * (telefones faltantes → assinaturas → mapa tri-estado), exercitável
 * com a fronteira do serviço mockada.
 *
 * Proveniência por papel: a semântica do erro de assinatura depende
 * do papel do espectador (parceiro converte erro em ausente; admin
 * não), então o conjunto de assinaturas/resoluções carrega a chave
 * do papel que o produziu (`resolutionViewerKeyRef`). A cada
 * execução do efeito, se a chave registrada difere da corrente —
 * troca de `isAdmin` ou de `uid` com a tela montada — o conjunto
 * inteiro é invalidado (teardown de todas as assinaturas + mapa
 * limpo) e a reconciliação, idempotente, reconstrói tudo sob o
 * papel corrente. Não há papel registrado por assinatura: a chave
 * é do conjunto, e mudou o papel, cai tudo.
 */
export function useWhatsAppMissingChatDocs(params: {
  conversations: WhatsAppConversation[];
  customers: Customer[];
  viewer: WhatsAppConversationViewer;
}): ReadonlyMap<string, WhatsAppConversation | null> {
  const { conversations, customers, viewer } = params;
  const isAdmin = viewer.isAdmin;
  const viewerUid = viewer.uid;

  const [resolvedChatDocs, setResolvedChatDocs] = useState<
    ReadonlyMap<string, WhatsAppConversation | null>
  >(new Map());
  const missingDocSubscriptionsRef = useRef(new Map<string, () => void>());
  // Proveniência do conjunto de assinaturas/resoluções vigente: a
  // chave do papel (papel + uid) sob o qual elas nasceram. A
  // semântica do erro é dependente do papel, então resolução sem
  // proveniência é resolução errada esperando a troca de papel —
  // ver `shouldInvalidateWhatsAppMissingDocResolutions`.
  const resolutionViewerKeyRef = useRef<string | null>(null);
  const ownershipGenerationRef = useRef(0);
  const nextSubscriptionTokenRef = useRef(0);
  const subscriptionTokensRef = useRef(new Map<string, number>());
  const queuedOwnershipPhonesRef = useRef(new Map<string, number>());
  const flushScheduledRef = useRef(false);
  const pendingOwnershipPhonesRef = useRef(new Map<string, number>());

  const missingCustomerPhones = useMemo(() => {
    const listed = new Set<string>();
    for (const chat of conversations) {
      const phone = normalizePhoneForWhatsApp(chat.phone);
      if (phone) listed.add(phone);
    }
    const missing = new Set<string>();
    for (const cust of customers) {
      const phone = normalizePhoneForWhatsApp(cust.phone);
      if (phone && !listed.has(phone)) missing.add(phone);
    }
    return missing;
  }, [conversations, customers]);

  // Somente admin: quando o telefone já está representado na janela de 100
  // por outro documento (ex.: o fio legado), recupera também os fios
  // compostos `<phone>__<customer.userId>` de parceiros que ficaram fora
  // da janela (follow-up P2 do #459). Não-admin NUNCA adiciona compostos
  // de terceiros aqui (fronteira de isolamento).
  const missingAdminCompositeDocIds = useMemo(() => {
    if (!isAdmin) return new Set<string>();
    const listedPhones = new Set<string>();
    const listedIds = new Set<string>();
    for (const chat of conversations) {
      if (typeof chat.id === 'string' && chat.id) {
        listedIds.add(chat.id);
      }
      const phone = normalizePhoneForWhatsApp(chat.phone);
      if (phone) {
        listedPhones.add(phone);
      }
    }
    const missing = new Set<string>();
    for (const cust of customers) {
      const phone = normalizePhoneForWhatsApp(cust.phone);
      const ownerUid = typeof cust.userId === 'string' && cust.userId ? cust.userId : null;
      if (!phone || !ownerUid || !listedPhones.has(phone)) continue;
      const compositeId = `${phone}__${ownerUid}`;
      if (!listedIds.has(compositeId)) {
        missing.add(compositeId);
      }
    }
    return missing;
  }, [isAdmin, conversations, customers]);

  const missingDocIds = useMemo(() => {
    if (!isAdmin || missingAdminCompositeDocIds.size === 0) {
      return missingCustomerPhones;
    }
    const ids = new Set<string>(missingCustomerPhones);
    for (const compositeId of missingAdminCompositeDocIds) {
      ids.add(compositeId);
    }
    return ids;
  }, [missingCustomerPhones, missingAdminCompositeDocIds, isAdmin]);

  useEffect(() => {
    const subscriptions = missingDocSubscriptionsRef.current;
    // TROCA DE PAPEL/CONTA com a tela montada (promoção a admin ao
    // vivo, troca de usuário sem desmontar): as resoluções e as
    // assinaturas nasceram sob o papel antigo e a semântica delas é
    // do papel antigo — cai TUDO e limpa o mapa ANTES de
    // reconciliar; a reconstrução abaixo (idempotente) recria cada
    // assinatura sob o papel corrente e as resoluções renascem da
    // fonte. Sem isto, as dependências `isAdmin`/`uid` deste efeito
    // seriam mortas: a guarda `subscriptions.has(phone)` pularia
    // todas as assinaturas existentes e nenhum `null` de parceiro
    // (resolvido-ausente) seria revisitado — o merge sintetizaria a
    // linha com o dono do cliente pela sessão inteira.
    if (shouldInvalidateWhatsAppMissingDocResolutions(resolutionViewerKeyRef.current, viewer)) {
      ownershipGenerationRef.current += 1;
      subscriptionTokensRef.current.clear();
      queuedOwnershipPhonesRef.current.clear();
      pendingOwnershipPhonesRef.current.clear();
      flushScheduledRef.current = false;
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
      setResolvedChatDocs((prev) => (prev.size === 0 ? prev : new Map()));
    }
    resolutionViewerKeyRef.current = getWhatsAppMissingDocResolutionViewerKey(viewer);

    const scheduleOwnershipCheck = (phone: string, subscriptionToken: number) => {
      if (isAdmin) return;
      if (subscriptionTokensRef.current.get(phone) !== subscriptionToken) return;
      if (
        queuedOwnershipPhonesRef.current.get(phone) === subscriptionToken ||
        pendingOwnershipPhonesRef.current.get(phone) === subscriptionToken
      ) {
        return;
      }
      queuedOwnershipPhonesRef.current.set(phone, subscriptionToken);
      if (flushScheduledRef.current) return;
      flushScheduledRef.current = true;
      const gen = ownershipGenerationRef.current;

      queueMicrotask(() => {
        flushScheduledRef.current = false;
        if (ownershipGenerationRef.current !== gen) return;
        const batchEntries = Array.from(queuedOwnershipPhonesRef.current.entries()).filter(
          ([p, tok]) => subscriptionTokensRef.current.get(p) === tok && subscriptions.has(p)
        );
        queuedOwnershipPhonesRef.current.clear();
        if (batchEntries.length === 0) return;

        for (let i = 0; i < batchEntries.length; i += OWNERSHIP_BATCH_LIMIT) {
          const chunk = batchEntries.slice(i, i + OWNERSHIP_BATCH_LIMIT);
          const chunkPhones = chunk.map(([p]) => p);
          for (const [p, tok] of chunk) pendingOwnershipPhonesRef.current.set(p, tok);

          void Promise.resolve(firebaseWhatsAppService.checkChatOwnership(chunkPhones))
            .then((ownership) => {
              if (ownershipGenerationRef.current !== gen) return;
              for (const [p, tok] of chunk) {
                if (pendingOwnershipPhonesRef.current.get(p) === tok) {
                  pendingOwnershipPhonesRef.current.delete(p);
                }
              }
              // Calcula os alvos de checagem de fio composto FORA do updater
              // de estado (o React pode adiar o updater para a fase de render):
              // assim o loop abaixo nunca depende de efeito colateral do updater.
              const otherPhonesForCompositeCheck: Array<[string, number]> = viewerUid
                ? chunk.filter(
                    ([p, tok]) =>
                      subscriptionTokensRef.current.get(p) === tok &&
                      subscriptions.has(p) &&
                      ownership?.[p] === 'other'
                  )
                : [];
              setResolvedChatDocs((prev) => {
                let next: Map<string, WhatsAppConversation | null> | null = null;
                const ensureNext = () => {
                  if (!next) next = new Map(prev);
                  return next;
                };
                for (const [p, tok] of chunk) {
                  if (
                    subscriptionTokensRef.current.get(p) !== tok ||
                    !subscriptions.has(p)
                  ) {
                    continue;
                  }
                  const status = ownership?.[p];
                  if (status === 'absent') {
                    if (prev.get(p) !== null) ensureNext().set(p, null);
                  } else if (status === 'other') {
                    ensureNext().set(p, createForeignChatOwnershipMarker(p));
                  } else if (status === 'own') {
                    // Documento é do próprio parceiro (Rules permitem a
                    // leitura): não sintetizar por cima; remove eventual
                    // `null` antigo se existir.
                    if (prev.get(p) === null) ensureNext().delete(p);
                  } else {
                    // Status ausente/inesperado: mantém não resolvido.
                    if (prev.has(p)) ensureNext().delete(p);
                  }
                }
                return next ?? prev;
              });

              // P2 recuperação de fio composto fora do limit(100):
              // feito fora do updater de estado para manter o updater puro.
              for (const [p, tok] of otherPhonesForCompositeCheck) {
                if (
                  ownershipGenerationRef.current !== gen ||
                  subscriptionTokensRef.current.get(p) !== tok ||
                  !subscriptions.has(p)
                ) {
                  continue;
                }
                const scopedDocId = `${p}__${viewerUid}`;
                const prevUnsub = subscriptions.get(p);
                let compositeActive = true;
                const isCompositeCurrent = () =>
                  compositeActive &&
                  ownershipGenerationRef.current === gen &&
                  subscriptionTokensRef.current.get(p) === tok &&
                  subscriptions.has(p);
                const setForeignFallback = () => {
                  setResolvedChatDocs((curr) => {
                    const marker = createForeignChatOwnershipMarker(p);
                    if (curr.get(p)?.userId === marker.userId) return curr;
                    const updated = new Map(curr);
                    updated.set(p, marker);
                    return updated;
                  });
                };
                const compositeUnsub = firebaseWhatsAppService.subscribeConversation(
                  scopedDocId,
                  (compositeChat) => {
                    if (!isCompositeCurrent()) return;
                    if (compositeChat) {
                      setResolvedChatDocs((curr) => {
                        if (curr.get(p) === compositeChat) return curr;
                        const updated = new Map(curr);
                        updated.set(p, compositeChat);
                        return updated;
                      });
                    } else {
                      setForeignFallback();
                    }
                  },
                  () => {
                    if (!isCompositeCurrent()) return;
                    setForeignFallback();
                  }
                );
                subscriptions.set(p, () => {
                  compositeActive = false;
                  compositeUnsub();
                  prevUnsub?.();
                });
              }
            })
            .catch(() => {
              if (ownershipGenerationRef.current !== gen) return;
              for (const [p, tok] of chunk) {
                if (pendingOwnershipPhonesRef.current.get(p) === tok) {
                  pendingOwnershipPhonesRef.current.delete(p);
                }
              }
              // Callable falhou/indisponível: mantém NÃO resolvido
              // (nunca presumir `absent` no erro).
              setResolvedChatDocs((prev) => {
                let next: Map<string, WhatsAppConversation | null> | null = null;
                for (const [p, tok] of chunk) {
                  if (
                    subscriptionTokensRef.current.get(p) !== tok ||
                    !subscriptions.has(p)
                  ) {
                    continue;
                  }
                  if (prev.has(p)) {
                    if (!next) next = new Map(prev);
                    next.delete(p);
                  }
                }
                return next ?? prev;
              });
            });
        }
      });
    };
    // Assina os documentos faltantes ainda sem assinatura.
    for (const phone of missingDocIds) {
      if (subscriptions.has(phone)) continue;
      // Guarda de geração da assinatura: derrubada POR NÓS (troca
      // de papel, saída do conjunto faltante, desmontagem), ela não
      // escreve mais — um callback já enfileirado da assinatura
      // morta não pode gravar resolução com a semântica do papel
      // antigo nem pisar no registro da assinatura que a substituiu
      // (o mesmo idioma `active` da fonte da conversa aberta). O
      // erro terminal não passa por aqui: quem encerra a assinatura
      // nele é o tombstone abaixo, como na rodada 1.
      let active = true;
      nextSubscriptionTokenRef.current += 1;
      const subscriptionToken = nextSubscriptionTokenRef.current;
      subscriptionTokensRef.current.set(phone, subscriptionToken);
      const rawUnsubscribe = firebaseWhatsAppService.subscribeConversation(
        phone,
        (chat) => {
          if (!active) return;
          setResolvedChatDocs((prev) => {
            if (prev.get(phone) === chat) return prev;
            const next = new Map(prev);
            next.set(phone, chat);
            return next;
          });
        },
        () => {
          if (!active) return;
          // Erro terminal NÃO é documento ausente para o admin (a
          // mesma regra da fonte da conversa aberta, P2-1 do #440):
          // qualquer resolução anterior (ex.: snapshot ausente do
          // cache antes da negação do servidor) é apagada para o
          // telefone voltar a NÃO resolvido e o fail-safe do merge
          // governar. Só o parceiro comum, cuja leitura de documento
          // inexistente/alheio as regras negam, converte o erro em
          // ausente — e para ele a decisão é no-op de qualquer forma.
          const resolved = resolveWhatsAppChatDocStateOnSubscriptionError(
            { uid: viewerUid, isAdmin },
            phone
          );
          if (resolved) {
            // Não-admin: permission-denied não distingue doc inexistente
            // de doc de outro parceiro — consulta o callable de posse
            // (em lote) antes de gravar `null` (absent) ou marcador `other`.
            scheduleOwnershipCheck(phone, subscriptionToken);
          } else {
            setResolvedChatDocs((prev) => {
              if (!prev.has(phone)) return prev;
              const next = new Map(prev);
              next.delete(phone);
              return next;
            });
          }
          // A assinatura morre no erro terminal: o telefone segue
          // registrado com um unsubscribe vazio para não virar loop
          // de reassina­turas a cada snapshot — o estado persiste na
          // sessão, como na fonte da conversa aberta.
          subscriptions.set(phone, () => {});
        }
      );
      subscriptions.set(phone, () => {
        active = false;
        rawUnsubscribe();
      });
    }
    // Derruba a assinatura dos documentos que não faltam mais (a
    // conversa entrou na lista ou o cliente saiu da base) e limpa a
    // resolução deles: quem manda volta a ser a lista.
    for (const [phone, unsubscribe] of Array.from(subscriptions.entries())) {
      if (!missingDocIds.has(phone)) {
        unsubscribe();
        subscriptions.delete(phone);
        subscriptionTokensRef.current.delete(phone);
        queuedOwnershipPhonesRef.current.delete(phone);
        pendingOwnershipPhonesRef.current.delete(phone);
        setResolvedChatDocs((prev) => {
          if (!prev.has(phone)) return prev;
          const next = new Map(prev);
          next.delete(phone);
          return next;
        });
      }
    }
  }, [missingDocIds, isAdmin, viewerUid]);

  // Ao desmontar a tela, nenhuma assinatura de documento faltante
  // sobrevive.
  useEffect(() => {
    const subscriptions = missingDocSubscriptionsRef.current;
    return () => {
      ownershipGenerationRef.current += 1;
      subscriptionTokensRef.current.clear();
      queuedOwnershipPhonesRef.current.clear();
      pendingOwnershipPhonesRef.current.clear();
      flushScheduledRef.current = false;
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    };
  }, []);

  return resolvedChatDocs;
}
