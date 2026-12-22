import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Order } from '../../types';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Badge } from '../ui/badge';
import { Checkbox } from '../ui/checkbox';
import { Skeleton } from '../ui/skeleton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { ImageOff, Loader2, MessageCircle, PenLine, Save, Trash2, Upload, X, ZoomIn } from 'lucide-react';
import { toast } from 'sonner';
import {
  ORDER_NOTICE_DEFINITIONS,
  ORDER_NOTICE_KINDS,
  OrderNoticeImageChoice,
  OrderNoticeKind,
  OrderNoticeUploadedImage,
  SAVED_ORDER_NOTICE_NAME_MAX_LENGTH,
  SavedOrderNoticeTemplate,
  SavedOrderNoticeTemplateImage,
  getOrderNoticeEffectiveMessage,
  getOrderNoticePhoneWarning,
  getOrderNoticeSendError,
  getSavedOrderNoticeDuplicateNameError,
  interpolateOrderNoticeTemplate,
  normalizeSavedOrderNoticeName,
  parseSavedOrderNoticeSelection,
  resolveEffectiveOrderNoticeImage,
  resolveOrderNoticeSendMode,
  resolveOrderNoticeTemplate,
  resolveSavedOrderNoticeImage,
  savedOrderNoticeSelectionValue,
  savedOrderNoticeTemplateIdForName,
  sortSavedOrderNoticeTemplates,
  suggestOrderNoticeSelection,
  validateSavedOrderNoticeTemplateInput,
} from '../../utils/whatsappNotices';
import { firebaseStorageService } from '../../../services/firebaseStorageService';
import { firebaseNoticeTemplateService } from '../../../services/firebaseNoticeTemplateService';
import {
  PreparedWhatsAppImage,
  downloadBlobFile,
  fetchWhatsAppImageFile,
  resolveOrderNoticeSendMessage,
  resolveShareFeedback,
  shareFileOrWhatsApp,
} from '../../utils/whatsappShare';

export interface OrderWhatsAppNoticeTemplates {
  ready?: string;
  pickupReminder?: string;
  paymentReceived?: string;
}

interface OrderWhatsAppNoticesSectionProps {
  order: Order;
  businessName?: string;
  templates?: OrderWhatsAppNoticeTemplates;
  /**
   * Trava de envio (ex.: pedido arquivado): a seção continua visível, mas
   * inerte — seleção, texto e botão de enviar desabilitados, com o motivo
   * exibido. Não confundir com o gate de origem (`shouldShowOrderWhatsAppNotices`),
   * que decide se a seção existe.
   */
  disabled?: boolean;
}

/**
 * Rótulo do editor no menu "Tipo de aviso": o antigo "Personalizado" virou
 * "Novo personalizado…" — é onde se compõe um aviso novo (texto + imagem
 * enviada) e, se quiser, ele é SALVO como modelo nomeado. Os modelos
 * salvos entram no menu pelo próprio nome, entre os fixos e o editor.
 */
const NEW_CUSTOM_LABEL = 'Novo personalizado…';

/** Estado da carga dos modelos salvos do dono (ver loadSavedTemplates). */
type SavedTemplatesLoadState = 'loading' | 'ready' | 'error';

export function OrderWhatsAppNoticesSection({ order, businessName, templates, disabled = false }: OrderWhatsAppNoticesSectionProps) {
  // Seleção do menu "Tipo de aviso": um aviso fixo (OrderNoticeKind), o
  // editor ('custom') ou um modelo salvo (`saved:<id>`, ver
  // parseSavedOrderNoticeSelection) — por isso o estado é string.
  const [selection, setSelection] = useState<string>('order-ready');
  const [suggestedSelection, setSuggestedSelection] = useState<OrderNoticeKind | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<OrderNoticeKind, string>>>({});
  const [customText, setCustomText] = useState('');
  const [customImageChoice, setCustomImageChoice] = useState<OrderNoticeImageChoice>('none');
  // Imagem personalizada ENVIADA pela operadora (upload otimizado e
  // deduplicado por hash no bucket). Enquanto ela existe, é a arte do
  // Personalizado — escolher uma arte oficial no seletor a substitui
  // (limpa este estado) e enviar outra imagem substitui a anterior.
  const [customUploadedImage, setCustomUploadedImage] = useState<OrderNoticeUploadedImage | null>(null);
  const [customImageUploading, setCustomImageUploading] = useState(false);
  const [customImageError, setCustomImageError] = useState<string | null>(null);
  const customImageInputRef = useRef<HTMLInputElement | null>(null);
  // Pedido dono do upload em voo: se a operadora trocar de pedido com o
  // upload em andamento, o resultado tardio não pode cair no pedido novo.
  const customUploadOrderIdRef = useRef<string | null>(null);
  // Geração da escolha de imagem: trocar a arte no seletor (oficial ou
  // "Sem imagem") com um upload em voo incrementa a geração e invalida o
  // resultado pendente — ao concluir, ele NÃO sobrescreve a escolha mais
  // nova da operadora. Mesmo espírito da guarda de troca de pedido acima.
  const customUploadGenerationRef = useRef(0);
  // Arquivo da imagem personalizada montada, RETIDO no editor: é dele
  // que nasce a CÓPIA PRÓPRIA do modelo no salvamento. O resultado do
  // upload avulso ({url, hash}) aponta para o objeto COMPARTILHADO e
  // deduplicado por hash — o modelo salvo não pode referenciá-lo (a
  // cópia dele vive num caminho exclusivo, que só ele usa e que a
  // exclusão dele apaga). Sem o arquivo retido até o salvamento
  // concluir, não haveria bytes para criar essa cópia: trocar ou
  // remover a imagem no editor atualiza/limpa este ref junto.
  const customImageFileRef = useRef<File | null>(null);
  // Dono (pedido) e geração do SALVAMENTO em voo (achado do revisor
  // interno no PR #402): handleSaveTemplate não tinha a guarda que o
  // upload e a carga da lista já têm — trocar de pedido com o Salvar em
  // voo fazia a conclusão tardia cair sobre a seção do pedido NOVO
  // (selecionava o modelo nele e apagava o que a operadora estivesse
  // digitando lá). Espelha o padrão do upload: o efeito de troca de
  // pedido anula o dono e avança a geração, e a conclusão só aplica
  // seleção/resets se o salvamento ainda for o vigente. O modelo entra
  // na lista de qualquer forma (ele é do dono, não do pedido) e o toast
  // de sucesso continua valendo.
  const saveTemplateOrderIdRef = useRef<string | null>(null);
  const saveTemplateOwnerRef = useRef<string | null>(null);
  const saveTemplateGenerationRef = useRef(0);
  // Dono (pedido) e geração da EXCLUSÃO em voo (achado do Codex no
  // PR #402): a conclusão de handleDeleteTemplate não tinha guarda
  // nenhuma — trocar de pedido/tenant com a exclusão pendente fazia a
  // conclusão tardia resetar a seleção do pedido NOVO e disparar a
  // recarga com o dono ANTIGO, e essa recarga reivindica o ref de dono
  // da carga, de modo que a lista do tenant anterior substituía a do
  // atual na tela. Espelha a guarda do salvamento: o efeito de troca
  // de pedido anula o dono e avança a geração, e a conclusão só reseta
  // e recarrega se a exclusão ainda for a vigente e o dono exibido for
  // o dela. A exclusão em si já aconteceu no serviço (ela é do dono,
  // não do pedido) e o toast de sucesso continua valendo.
  const deleteTemplateOrderIdRef = useRef<string | null>(null);
  const deleteTemplateGenerationRef = useRef(0);
  // Modo de envio: o checkbox "Enviar com o texto" nasce DESMARCADO sempre
  // (padrão = enviar só a arte) e renasce a cada pedido exibido, no mesmo
  // efeito que reseta seleção e rascunhos. Trocar de aviso dentro do mesmo
  // pedido NÃO reseta a escolha.
  const [sendWithTextChoice, setSendWithTextChoice] = useState(false);
  const [sending, setSending] = useState(false);
  // Prévia ampliada da arte (lightbox): a miniatura do slot é cortada
  // (object-cover em altura fixa); clicar nela abre a imagem INTEIRA
  // (object-contain) num diálogo sobre o modal do pedido.
  const [imagePreviewOpen, setImagePreviewOpen] = useState(false);

  // Modelos salvos do dono do tenant (subcoleção whatsappNoticeTemplates):
  // a lista carrega junto da seção, por dono do pedido. A carga é
  // DEGRADÁVEL de propósito: se ela falhar, os avisos fixos e o editor
  // continuam utilizáveis e só os modelos somem da lista (com um aviso
  // discreto) — diferente do gate de origem, que é fail-closed, aqui um
  // erro de leitura NÃO pode quebrar os avisos que já existiam.
  // A lista vive num INSTANTÂNEO ETIQUETADO COM O DONO dela (achado do
  // Codex no PR #402): trocar de tenant NÃO pode deixar os modelos do
  // dono anterior em cena enquanto a leitura do novo dono está pendente
  // — nessa janela o menu os oferecia, a seleção os resolvia (dava para
  // ENVIAR a arte/texto de um tenant ao cliente de outro) e a exclusão
  // chamava o serviço com o dono NOVO e o ID de um modelo do ANTIGO
  // (como o ID é determinístico pelo nome, um homônimo do dono novo era
  // excluído). Por isso NENHUM consumidor lê o instantâneo direto: a
  // lista e o estado de carga exibidos são DERIVADOS abaixo, e só valem
  // quando a etiqueta do instantâneo é o dono do pedido em tela. Na
  // troca de dono, a derivação devolve lista vazia + "carregando" já na
  // primeira renderização do pedido novo, antes de qualquer efeito; na
  // recarga do MESMO dono, a etiqueta continua casando e a lista segue
  // visível, sem flicker.
  const [savedTemplatesSnapshot, setSavedTemplatesSnapshot] = useState<{
    ownerId: string | null;
    templates: SavedOrderNoticeTemplate[];
  }>({ ownerId: null, templates: [] });
  const [savedTemplatesLoadState, setSavedTemplatesLoadState] = useState<SavedTemplatesLoadState>('loading');
  // Dono dono da carga em voo: trocar de pedido (outro tenant) no meio da
  // leitura não pode deixar a lista de um dono cair na seção de outro.
  const savedTemplatesOwnerRef = useRef<string | null>(null);
  // Geração POR CHAMADA de carga (achado do Codex no PR #402): a guarda
  // de dono sozinha não basta — duas cargas do MESMO dono podem se
  // entrelaçar. Com a carga inicial ainda pendente, a operadora salva um
  // modelo e a recarga pós-salvamento conclui primeiro (já com o modelo
  // novo); a resposta ANTIGA, concluindo depois, sobrescrevia a lista e
  // fazia o modelo recém-criado sumir dela — e o efeito de correção
  // trocava a seleção pro aviso fixo sugerido. Cada chamada avança a
  // geração e só a carga MAIS RECENTE aplica lista e estado; a resposta
  // de uma carga superada é descartada sem tocar em nada.
  const savedTemplatesLoadGenerationRef = useRef(0);
  // Dono EXIBIDO agora (o do pedido em tela), independente de qualquer
  // carga em voo: é a referência que a conclusão de um salvamento
  // confere DEPOIS de aguardar a recarga — a carga que o próprio
  // salvamento dispara reivindica o ref de carga para o dono dela, então
  // só este ref diz se a tela ainda está naquele dono quando ela volta.
  const displayedSavedTemplatesOwnerRef = useRef<string | null>(null);
  // Lista e estado de carga EXIBIDOS: os do instantâneo, mas só quando
  // ele é do dono do pedido em tela (ver savedTemplatesSnapshot). Fora
  // disso — troca de dono com a leitura do novo pendente —, a seção se
  // comporta como se não houvesse modelo nenhum: o menu não oferece os
  // do dono anterior, uma seleção `saved:<id>` dele resolve como
  // inexistente (mensagem vazia, sem arte — nunca o conteúdo dele nem a
  // arte oficial, o comportamento de seleção pendurada já provado) e
  // nenhum caminho de exclusão o alcança. TODOS os consumidores da
  // lista (menu, seleção, rascunhos, salvamento, exclusão) leem ESTAS
  // derivações, nunca o instantâneo.
  const savedTemplates =
    savedTemplatesSnapshot.ownerId === order.userId ? savedTemplatesSnapshot.templates : [];
  const displayedSavedTemplatesLoadState: SavedTemplatesLoadState =
    savedTemplatesSnapshot.ownerId === order.userId ? savedTemplatesLoadState : 'loading';
  // Rascunhos de ENVIO por modelo salvo: editar o texto com um modelo
  // selecionado vale só para aquele envio (como os rascunhos dos fixos) —
  // o modelo salvo NUNCA é alterado pela caixa de texto.
  const [savedDrafts, setSavedDrafts] = useState<Record<string, string>>({});
  // Editor de modelo novo: nome digitado, salvamento em voo e erro inline.
  const [newTemplateName, setNewTemplateName] = useState('');
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [saveTemplateError, setSaveTemplateError] = useState<string | null>(null);
  // Exclusão do modelo selecionado (com confirmação).
  const [deleteTemplateDialogOpen, setDeleteTemplateDialogOpen] = useState(false);
  const [deletingTemplate, setDeletingTemplate] = useState(false);

  // Ao trocar de pedido, pré-marca o aviso sugerido pelo status do pedido
  // (suggestOrderNoticeSelection) com textos recém-interpolados. A
  // sugestão é calculada UMA vez por pedido exibido (efeito chaveado por
  // order.id): a operadora pode trocar livremente depois, sem a sugestão
  // se impor de novo a cada render. Sem regra aplicável, mantém a seleção
  // inicial de sempre ('order-ready').
  useEffect(() => {
    const suggestion = suggestOrderNoticeSelection(order);
    setSuggestedSelection(suggestion);
    setSelection(suggestion ?? 'order-ready');
    setSendWithTextChoice(false);
    setDrafts({});
    setCustomText('');
    setCustomImageChoice('none');
    setCustomUploadedImage(null);
    setCustomImageError(null);
    setCustomImageUploading(false);
    setImagePreviewOpen(false);
    setSavedDrafts({});
    setNewTemplateName('');
    setSaveTemplateError(null);
    setSavingTemplate(false);
    setDeleteTemplateDialogOpen(false);
    setDeletingTemplate(false);
    customUploadOrderIdRef.current = null;
    customUploadGenerationRef.current += 1;
    customImageFileRef.current = null;
    saveTemplateOrderIdRef.current = null;
    saveTemplateOwnerRef.current = null;
    saveTemplateGenerationRef.current += 1;
    deleteTemplateOrderIdRef.current = null;
    deleteTemplateGenerationRef.current += 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);

  // Carga dos modelos salvos do dono do pedido. Recarrega quando o DONO
  // muda (não a cada pedido do mesmo dono) e após salvar/excluir. O
  // resultado tardio de um dono anterior é descartado pela guarda de
  // dono, e o de uma carga SUPERADA do mesmo dono, pela geração por
  // chamada (ver savedTemplatesLoadGenerationRef). Retorna true quando
  // ESTA carga aplicou a lista lida com sucesso — o salvamento usa o
  // retorno para preservar o modelo recém-criado quando a RECARGA
  // falha (ver handleSaveTemplate); uma carga superada retorna false
  // sem ter tocado no estado — a lista que vale é a da carga mais
  // recente, nunca a dela.
  const loadSavedTemplates = useCallback(async (ownerId: string): Promise<boolean> => {
    if (!ownerId) return false;
    const loadGeneration = ++savedTemplatesLoadGenerationRef.current;
    savedTemplatesOwnerRef.current = ownerId;
    setSavedTemplatesLoadState('loading');
    const isLatestLoad = () =>
      savedTemplatesLoadGenerationRef.current === loadGeneration
      && savedTemplatesOwnerRef.current === ownerId;
    try {
      const list = await firebaseNoticeTemplateService.listTemplates(ownerId);
      if (!isLatestLoad()) return false;
      setSavedTemplatesSnapshot({ ownerId, templates: list });
      setSavedTemplatesLoadState('ready');
      return true;
    } catch {
      if (!isLatestLoad()) return false;
      // Degradação registrada: sem a lista, a seção segue com os avisos
      // fixos e o editor; os modelos apenas não aparecem.
      setSavedTemplatesSnapshot({ ownerId, templates: [] });
      setSavedTemplatesLoadState('error');
      return false;
    }
  }, []);

  useEffect(() => {
    displayedSavedTemplatesOwnerRef.current = order.userId;
    void loadSavedTemplates(order.userId);
  }, [order.userId, loadSavedTemplates]);

  // Troca de DONO (tenant), mesmo com o mesmo pedido em tela: os
  // rascunhos de envio são chaveados pelo ID do modelo — e o ID é
  // determinístico pelo nome, IGUAL entre tenants para nomes iguais —
  // então um rascunho digitado sobre o "Natal" de um tenant vazaria
  // para o "Natal" homônimo do outro quando a lista dele carregasse.
  // Rascunho é do dono, como a lista: troca de dono zera os rascunhos e
  // fecha uma confirmação de exclusão aberta (o modelo dela é do dono
  // anterior; com a lista segregada, a seleção já não o resolve, e a
  // confirmação não pode ficar de pé sobre um modelo fora de cena).
  useEffect(() => {
    setSavedDrafts({});
    setDeleteTemplateDialogOpen(false);
  }, [order.userId]);

  // Derivações da seleção: qual modelo salvo está selecionado (se algum),
  // se a seleção é o editor e qual aviso fixo está selecionado (se algum).
  const savedTemplateId = parseSavedOrderNoticeSelection(selection);
  const selectedSavedTemplate = savedTemplateId
    ? (savedTemplates.find((template) => template.id === savedTemplateId) ?? null)
    : null;
  const isCustomEditor = selection === 'custom';
  const officialKind: OrderNoticeKind | null = (ORDER_NOTICE_KINDS as string[]).includes(selection)
    ? (selection as OrderNoticeKind)
    : null;

  // Se a lista (re)carregou e o modelo selecionado não existe mais (foi
  // excluído em outra sessão), a seleção volta ao aviso sugerido/fixo —
  // nunca fica pendurada num modelo fantasma.
  useEffect(() => {
    if (displayedSavedTemplatesLoadState !== 'ready') return;
    if (savedTemplateId && !selectedSavedTemplate) {
      setSelection(suggestedSelection ?? 'order-ready');
    }
  }, [displayedSavedTemplatesLoadState, savedTemplateId, selectedSavedTemplate, suggestedSelection]);

  // Opções do menu "Tipo de aviso": os 3 fixos, cada modelo salvo PELO
  // NOME e, ao final, o editor de modelo novo.
  const selectionOptions = useMemo(
    () => [
      ...ORDER_NOTICE_KINDS.map((kind) => ({
        value: kind as string,
        label: ORDER_NOTICE_DEFINITIONS[kind].label,
      })),
      ...savedTemplates.map((template) => ({
        value: savedOrderNoticeSelectionValue(template.id),
        label: template.name,
      })),
      { value: 'custom', label: NEW_CUSTOM_LABEL },
    ],
    [savedTemplates],
  );

  // Template salvo vazio/só espaços = "usar o texto padrão", de forma
  // explícita via resolveOrderNoticeTemplate (nunca aviso em branco).
  const templateFor = (kind: OrderNoticeKind): string => {
    const saved =
      kind === 'order-ready'
        ? templates?.ready
        : kind === 'pickup-reminder'
          ? templates?.pickupReminder
          : templates?.paymentReceived;
    return resolveOrderNoticeTemplate(saved, ORDER_NOTICE_DEFINITIONS[kind].defaultTemplate);
  };

  const currentMessage = useMemo(() => {
    if (isCustomEditor) {
      return interpolateOrderNoticeTemplate(customText, order, businessName);
    }
    if (selectedSavedTemplate) {
      // Modelo salvo: o rascunho de envio (se houver) manda; sem rascunho,
      // o texto do modelo interpolado. O modelo em si nunca é editado aqui.
      const draft = savedDrafts[selectedSavedTemplate.id];
      if (draft !== undefined) return draft;
      return interpolateOrderNoticeTemplate(selectedSavedTemplate.text, order, businessName);
    }
    if (!officialKind) return '';
    const draft = drafts[officialKind];
    if (draft !== undefined) return draft;
    return interpolateOrderNoticeTemplate(templateFor(officialKind), order, businessName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCustomEditor, selectedSavedTemplate, savedDrafts, officialKind, drafts, customText, order, businessName, templates]);

  // Arte vigente por FONTE ÚNICA: no Personalizado, a imagem personalizada
  // enviada (quando há) é a arte; senão, a arte oficial da seleção. Com a
  // imagem enviada, ela conta como arte para TODOS os efeitos da seção —
  // pré-carga, prévia e os modos de envio destravados (hasImage).
  // Seleção de MODELO SALVO sem o modelo na lista (ex.: a recarga após
  // salvar falhou) NUNCA cai na arte oficial: sem o modelo, não há arte
  // — cair no fallback 'order-ready' poderia enviar a arte de "Pedido
  // pronto" no lugar do aviso personalizado (achado do Codex no #402).
  const selectedImage = selectedSavedTemplate
    ? resolveSavedOrderNoticeImage(selectedSavedTemplate)
    : savedTemplateId
      ? null
      : resolveEffectiveOrderNoticeImage(
          isCustomEditor ? 'custom' : (officialKind ?? 'order-ready'),
          customImageChoice,
          customUploadedImage,
        );

  // Pré-carga da arte do aviso selecionado: a imagem é baixada quando a
  // operadora SELECIONA o aviso, não dentro do clique de enviar. Em
  // conexão lenta, buscar a imagem no clique pode estourar a ativação
  // transitória do usuário — o navigator.share rejeitaria com
  // NotAllowedError e o window.open do fallback seria bloqueado.
  const [preparedImage, setPreparedImage] = useState<(PreparedWhatsAppImage & { imagePath: string }) | null>(null);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const preloadPromiseRef = useRef<{ imagePath: string; promise: Promise<PreparedWhatsAppImage | null> } | null>(null);
  const selectedImagePath = selectedImage?.imagePath ?? null;

  useEffect(() => {
    setPreparedImage(null);
    setImageLoadFailed(false);
    preloadPromiseRef.current = null;
    if (!selectedImage) return;

    let cancelled = false;
    const promise = fetchWhatsAppImageFile(selectedImage.imagePath, selectedImage.imageFilename);
    preloadPromiseRef.current = { imagePath: selectedImage.imagePath, promise };
    promise.then((prepared) => {
      if (cancelled) return;
      if (prepared) {
        setPreparedImage({ ...prepared, imagePath: selectedImage.imagePath });
      } else {
        // A arte não carregou: o envio segue só com a mensagem (fallback
        // só-texto), e o feedback do envio avisa que foi sem a arte.
        setImageLoadFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedImagePath]);

  // Modo de envio resolvido (escolha da operadora + travas): personalizado
  // sem imagem ou arte que não carregou FORÇAM o envio com texto — ver
  // resolveOrderNoticeSendMode. A microcópia sob o checkbox e o selo ao
  // lado de "Mensagem do aviso" saem daqui, sempre coerentes com o que
  // será enviado de fato.
  const sendMode = resolveOrderNoticeSendMode({
    hasImage: !!selectedImage,
    imageLoadFailed,
    sendWithTextChoice,
  });

  // A microcópia da sugestão aparece só enquanto a seleção atual ainda é
  // a sugerida pelo status; na primeira troca manual, some.
  const isSuggestionActive = suggestedSelection !== null && selection === suggestedSelection;

  // Valor do menu da arte: nos avisos fixos, ele exibe (desabilitado) a
  // própria arte oficial; no Personalizado, reflete a escolha da operadora.
  const imageSelectValue: OrderNoticeImageChoice = isCustomEditor
    ? customImageChoice
    : (officialKind ?? 'none');

  // O salvamento em voo é DESTA tela? A trava dos campos do editor
  // (achado do Codex no PR #402) só vale enquanto o salvamento em voo
  // pertence ao pedido e ao dono EXIBIDOS: a conclusão dele limpa a
  // caixa e seleciona o modelo, e o digitado na espera se perderia em
  // silêncio. Se a operadora trocou de pedido — ou de tenant, com o
  // mesmo pedido em tela —, a conclusão antiga é descartada pelas
  // guardas de dono/geração e NÃO reseta esta seção: travar aqui
  // prenderia a edição legítima da tela nova enquanto o salvamento
  // antigo não assenta (o estado savingTemplate só zera no fim dele).
  const isSaveInFlightForDisplayedOrder = () =>
    savingTemplate
    && saveTemplateOrderIdRef.current === order.id
    && saveTemplateOwnerRef.current === order.userId;

  const handleMessageChange = (value: string) => {
    if (isCustomEditor) {
      // Texto do editor travado durante o salvamento DESTA tela (ver
      // isSaveInFlightForDisplayedOrder). A caixa já fica desabilitada
      // nesse estado; a guarda aqui é o mesmo desenho da guarda do
      // upload de imagem.
      if (isSaveInFlightForDisplayedOrder()) return;
      setCustomText(value);
    } else if (selectedSavedTemplate) {
      // Só o rascunho DESTE envio muda; o modelo salvo fica intacto.
      setSavedDrafts((prev) => ({ ...prev, [selectedSavedTemplate.id]: value }));
    } else if (officialKind) {
      setDrafts((prev) => ({ ...prev, [officialKind]: value }));
    }
  };

  // Escolher uma arte oficial no seletor SUBSTITUI a imagem personalizada
  // enviada (fonte única da arte): a personalizada é descartada da seção.
  // A troca também invalida um upload ainda em voo (a geração avança e o
  // botão destrava na hora): o resultado tardio é descartado em vez de
  // sobrescrever esta escolha mais nova.
  const handleCustomImageChoiceChange = (value: string) => {
    customUploadGenerationRef.current += 1;
    setCustomImageUploading(false);
    setCustomImageChoice(value as OrderNoticeImageChoice);
    setCustomUploadedImage(null);
    customImageFileRef.current = null;
    setCustomImageError(null);
  };

  // Upload da imagem personalizada: validação de assinatura, otimização
  // WebP e deduplicação por hash acontecem no FirebaseStorageService.
  // Qualquer falha (formato, compressão, rede) vira mensagem na seção e
  // não toca no restante do estado.
  async function handleCustomImageUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Limpa o input para permitir reenviar o mesmo arquivo depois.
    event.target.value = '';
    // Com o salvamento do modelo EM VOO, trocar a imagem é bloqueado
    // (achado do Codex no PR #402, o inverso da guarda do Salvar): o
    // upload novo seria descartado pelo incremento de geração quando o
    // salvamento termina, e o modelo persistiria com a imagem anterior
    // (ou nenhuma). Os controles já ficam desabilitados nesse estado; a
    // guarda aqui cobre qualquer outro caminho.
    if (!file || disabled || savingTemplate) return;

    const uploadOrderId = order.id;
    const uploadGeneration = ++customUploadGenerationRef.current;
    customUploadOrderIdRef.current = uploadOrderId;
    setCustomImageError(null);
    setCustomImageUploading(true);
    // O resultado só vale se NADA mudou desde o início do upload: nem o
    // pedido exibido, nem a escolha de imagem no seletor.
    const isCurrentUpload = () =>
      customUploadOrderIdRef.current === uploadOrderId
      && customUploadGenerationRef.current === uploadGeneration;
    try {
      const result = await firebaseStorageService.uploadNoticeCustomImage(file, order.userId);
      if (!isCurrentUpload()) return;
      // Ao ativar a imagem enviada, a escolha oficial volta para "Sem
      // imagem": se a operadora remover a personalizada depois, a seção
      // volta ao estado sem imagem — a arte oficial antiga NÃO ressurge.
      setCustomImageChoice('none');
      setCustomUploadedImage({ url: result.url, hash: result.hash });
      // O arquivo fica RETIDO junto da imagem montada: é ele que o
      // salvamento usa para criar a cópia própria do modelo (ver
      // customImageFileRef e handleSaveTemplate).
      customImageFileRef.current = file;
      if (result.deduplicated) {
        toast.success('Essa imagem já estava salva e foi reaproveitada, sem duplicar.');
      }
    } catch (error) {
      if (!isCurrentUpload()) return;
      setCustomImageError(
        error instanceof Error && error.message
          ? error.message
          : 'Não foi possível enviar a imagem. Tente novamente.',
      );
    } finally {
      if (isCurrentUpload()) {
        setCustomImageUploading(false);
      }
    }
  }

  // Salvar o aviso do editor como MODELO nomeado: guarda o texto como
  // digitado (com as variáveis) e a imagem ENVIADA (a arte oficial do menu
  // não entra no modelo). Salvo, ele entra na lista já selecionado e o
  // editor renasce limpo para o próximo.
  async function handleSaveTemplate() {
    // Guarda em profundidade (achado do Codex no PR #402): com o upload
    // da imagem EM ANDAMENTO, salvar persistiria o modelo sem a imagem
    // (ou com a anterior, numa troca) e o incremento de geração abaixo
    // descartaria o resultado pendente — e como modelo salvo não se
    // edita, o erro seria permanente. O botão já fica desabilitado
    // nesse estado; a guarda aqui cobre qualquer outro caminho.
    if (disabled || savingTemplate || customImageUploading) return;
    const name = normalizeSavedOrderNoticeName(newTemplateName);
    const validationError = validateSavedOrderNoticeTemplateInput({
      name,
      text: customText,
      hasImage: !!customUploadedImage,
    });
    if (validationError) {
      setSaveTemplateError(validationError);
      return;
    }
    // Nome duplicado é bloqueado aqui para feedback imediato; o serviço
    // confere de novo contra a lista atual antes de gravar.
    const duplicateError = getSavedOrderNoticeDuplicateNameError(savedTemplates, name);
    if (duplicateError) {
      setSaveTemplateError(duplicateError);
      return;
    }
    setSaveTemplateError(null);
    setSavingTemplate(true);
    // Guarda de dono/geração do salvamento (achado do revisor interno no
    // PR #402): pedido e geração capturados AGORA; se a operadora trocar
    // de pedido com o salvamento em voo, o efeito de troca anula o dono
    // e avança a geração, e a conclusão tardia NÃO aplica seleção nem
    // resets na seção do pedido novo — o modelo entra na lista de
    // qualquer forma e o toast continua valendo.
    const saveOwnerId = order.userId;
    const saveOrderId = order.id;
    const saveGeneration = saveTemplateGenerationRef.current;
    saveTemplateOrderIdRef.current = saveOrderId;
    saveTemplateOwnerRef.current = saveOwnerId;
    const isCurrentSave = () =>
      saveTemplateOrderIdRef.current === saveOrderId
      && saveTemplateGenerationRef.current === saveGeneration;
    try {
      // A imagem do modelo é a CÓPIA PRÓPRIA desta tentativa, criada
      // AGORA, neste salvamento: o arquivo retido no editor sobe para
      // um caminho único por tentativa (o ID determinístico do nome
      // mais um sufixo aleatório, gerado no serviço de Storage) e o
      // documento guarda a URL + esse caminho. O objeto compartilhado
      // do upload avulso NÃO é referenciado pelo modelo, e nenhuma
      // outra operação referencia o caminho desta tentativa — uma
      // exclusão antiga, mesmo pausada entre apagar o documento dela e
      // apagar o objeto dela, só alcança o objeto guardado naquele
      // documento. Sem o arquivo retido (defensivo: a imagem montada
      // sempre vem de um upload desta sessão, que o retém), não há
      // bytes para a cópia — o salvamento pede o reenvio em vez de
      // gravar um modelo sem a imagem que a operadora está vendo.
      let imageToSave: SavedOrderNoticeTemplateImage | null = null;
      if (customUploadedImage) {
        const imageFile = customImageFileRef.current;
        if (!imageFile) {
          throw new Error('A imagem deste modelo não está mais disponível. Envie a imagem de novo para salvar o modelo.');
        }
        const templateId = savedOrderNoticeTemplateIdForName(name);
        const uploaded = await firebaseStorageService.uploadNoticeTemplateImage(
          imageFile,
          saveOwnerId,
          templateId,
        );
        imageToSave = { url: uploaded.url, path: uploaded.path };
      }
      // Se a criação rejeitar DEPOIS do upload (duplicado numa corrida
      // ou qualquer falha), a tentativa apaga a PRÓPRIA cópia em melhor
      // esforço: o caminho é só dela, nenhum documento o referencia, e
      // a limpeza mira exatamente ele. Se a limpeza falhar, resta um
      // órfão não referenciado e inofensivo — e o erro que a operadora
      // vê continua sendo o da criação, nunca o da limpeza.
      let created: SavedOrderNoticeTemplate;
      try {
        created = await firebaseNoticeTemplateService.createTemplate(saveOwnerId, {
          name,
          text: customText,
          image: imageToSave,
        });
      } catch (createError) {
        if (imageToSave) {
          try {
            await firebaseStorageService.deleteNoticeTemplateImage(imageToSave.path);
          } catch {
            // Melhor esforço, registrado no desenho: o órfão é o
            // caminho desta tentativa e ninguém o referencia.
          }
        }
        throw createError;
      }
      // O modelo recém-criado entra no estado local ANTES de ser
      // selecionado e ANTES da recarga (achado do Codex no PR #402): se
      // a leitura seguinte falhar, a degradação da carga esvazia a lista
      // — sem esta inclusão, a seleção ficaria pendurada num modelo fora
      // da lista, com mensagem vazia e a arte podendo cair no aviso fixo.
      // A inclusão só vale enquanto a lista exibida é a do DONO do
      // salvamento (troca para um pedido de outro dono no meio do voo
      // não pode receber o modelo alheio na lista).
      const keepCreatedLocally = (list: SavedOrderNoticeTemplate[]) =>
        sortSavedOrderNoticeTemplates([...list.filter((template) => template.id !== created.id), created]);
      // A inclusão grava no instantâneo ETIQUETADO com o dono do
      // salvamento, partindo da lista DELE (se o instantâneo ainda é de
      // outro dono — a carga deste está pendente —, a base é vazia:
      // modelo de um dono nunca se mistura à lista de outro).
      const includeCreatedLocally = () =>
        setSavedTemplatesSnapshot((prev) => ({
          ownerId: saveOwnerId,
          templates: keepCreatedLocally(prev.ownerId === saveOwnerId ? prev.templates : []),
        }));
      if (displayedSavedTemplatesOwnerRef.current === saveOwnerId) {
        includeCreatedLocally();
      }
      if (isCurrentSave() && displayedSavedTemplatesOwnerRef.current === saveOwnerId) {
        const reloaded = await loadSavedTemplates(saveOwnerId);
        // REVALIDAÇÃO DEPOIS do await da recarga (achado do Codex no
        // PR #402): geração e dono conferidos ANTES não bastam — a
        // operadora pode trocar de pedido/tenant ENQUANTO a recarga
        // está pendente, e a conclusão não pode reincluir o modelo na
        // lista de outro tenant (quando a recarga antiga volta false),
        // limpar o editor do pedido novo nem selecionar nele o modelo
        // do salvamento anterior. Fora do pedido/dono, descarta em
        // silêncio: o modelo existe e aparece quando a operadora
        // voltar àquele pedido.
        if (isCurrentSave() && displayedSavedTemplatesOwnerRef.current === saveOwnerId) {
          if (!reloaded) {
            // A recarga falhou e esvaziou a lista: o modelo criado volta ao
            // estado, para seguir selecionado com a arte e o texto DELE.
            includeCreatedLocally();
          }
          // O editor renasce limpo e a seleção cai no modelo recém-salvo: o
          // texto/imagem que a operadora vê passam a vir do modelo.
          customUploadGenerationRef.current += 1;
          customImageFileRef.current = null;
          setCustomText('');
          setCustomImageChoice('none');
          setCustomUploadedImage(null);
          setCustomImageError(null);
          setCustomImageUploading(false);
          setNewTemplateName('');
          setSelection(savedOrderNoticeSelectionValue(created.id));
        }
      }
      toast.success(`Modelo "${name}" salvo.`);
    } catch (error) {
      // Erro tardio de um salvamento cujo pedido já saiu da tela também
      // não contamina a seção nova: o efeito de troca já limpou o erro
      // dela, e escrever aqui o reabriria no pedido errado.
      if (isCurrentSave()) {
        setSaveTemplateError(
          error instanceof Error && error.message
            ? error.message
            : 'Não foi possível salvar o modelo. Tente novamente.',
        );
      }
    } finally {
      // Idem para o destrave: com a troca de pedido, o efeito já zerou o
      // estado; um finally tardio não pode destravar o salvamento NOVO
      // que a operadora possa ter começado no pedido exibido.
      if (isCurrentSave()) {
        setSavingTemplate(false);
      }
    }
  }

  // Excluir o modelo selecionado (após a confirmação): ele some da lista
  // e a seleção volta ao aviso sugerido/fixo. A cópia da imagem dele no
  // bucket é apagada JUNTO (o caminho é exclusivo do modelo, então a
  // exclusão não consulta nem atinge nenhum outro; a semântica de
  // falha mora no serviço de modelos; decisão do Caio de 2026-12-21).
  // O serviço recebe o modelo EXIBIDO (este objeto, o mesmo que a
  // confirmação mostrou): a testemunha da exclusão é a versão que a
  // operadora viu — se outra aba recriou o modelo sob o mesmo ID
  // depois que a lista carregou, a exclusão desta tela é descartada
  // lá dentro em vez de apagar a recriação que ela nunca viu.
  async function handleDeleteTemplate() {
    if (!selectedSavedTemplate || deletingTemplate) return;
    const template = selectedSavedTemplate;
    setDeletingTemplate(true);
    // Guarda de dono/geração da exclusão (achado do Codex no PR #402):
    // pedido, dono e geração capturados AGORA, espelhando a do
    // salvamento. Se a operadora trocar de pedido com a exclusão em
    // voo, o efeito de troca anula o dono e avança a geração; se
    // trocar só de tenant (mesmo pedido), quem muda é o dono exibido.
    // Nos dois casos a conclusão tardia é descartada em silêncio —
    // sem resetar a seleção do pedido novo e, principalmente, sem
    // disparar a recarga com o dono antigo: operação antiga não pode
    // reivindicar a lista de novo.
    const deleteOwnerId = order.userId;
    const deleteOrderId = order.id;
    const deleteGeneration = deleteTemplateGenerationRef.current;
    deleteTemplateOrderIdRef.current = deleteOrderId;
    const isCurrentDelete = () =>
      deleteTemplateOrderIdRef.current === deleteOrderId
      && deleteTemplateGenerationRef.current === deleteGeneration;
    try {
      await firebaseNoticeTemplateService.deleteTemplate(deleteOwnerId, template);
      // Geração e dono exibido REVALIDADOS depois do await, antes de
      // qualquer reset e antes de iniciar a recarga — o mesmo desenho
      // da conclusão do salvamento.
      if (isCurrentDelete() && displayedSavedTemplatesOwnerRef.current === deleteOwnerId) {
        setSavedDrafts((prev) => {
          const next = { ...prev };
          delete next[template.id];
          return next;
        });
        setSelection(suggestedSelection ?? 'order-ready');
        setDeleteTemplateDialogOpen(false);
        await loadSavedTemplates(deleteOwnerId);
      }
      toast.success(`Modelo "${template.name}" excluído.`);
    } catch {
      // Erro tardio de uma exclusão cujo pedido já saiu da tela também
      // não contamina a seção nova.
      if (isCurrentDelete()) {
        toast.error('Não foi possível excluir o modelo. Tente novamente.');
      }
    } finally {
      // Idem para o destrave: com a troca de pedido, o efeito já zerou
      // o estado; um finally tardio não pode destravar a exclusão NOVA
      // que a operadora possa ter começado no pedido exibido.
      if (isCurrentDelete()) {
        setDeletingTemplate(false);
      }
    }
  }

  async function handleSend() {
    if (disabled) return;
    // A mensagem ENVIADA é interpolada na hora do envio: o rascunho editado
    // dos avisos fixos pode conter variáveis digitadas à mão ({empresa},
    // {data de entrega} etc.) e elas nunca vão literais para o cliente. O
    // texto na caixa de edição continua como a operadora digitou.
    const interpolatedMessage = resolveOrderNoticeSendMessage(currentMessage, order, businessName);

    setSending(true);
    try {
      // Usa a arte PRÉ-CARREGADA na seleção do aviso (sem fetch dentro do
      // clique, para não perder a ativação transitória do usuário). Se a
      // pré-carga ainda estiver em andamento, aguarda a mesma promessa já
      // em voo; se ela falhou, o envio segue só com a mensagem.
      let file: File | null = null;
      let blob: Blob | null = null;
      let failedToLoadImage = imageLoadFailed;
      if (selectedImage) {
        if (preparedImage && preparedImage.imagePath === selectedImage.imagePath) {
          file = preparedImage.file;
          blob = preparedImage.blob;
          failedToLoadImage = false;
        } else if (preloadPromiseRef.current && preloadPromiseRef.current.imagePath === selectedImage.imagePath) {
          const prepared = await preloadPromiseRef.current.promise;
          if (prepared) {
            file = prepared.file;
            blob = prepared.blob;
            failedToLoadImage = false;
          } else {
            failedToLoadImage = true;
          }
        } else {
          failedToLoadImage = true;
        }
      }

      // Modo de envio EFETIVO resolvido só DEPOIS do resultado da
      // pré-carga: se a arte falhou — inclusive uma falha que só se
      // revelou durante a espera acima, com o clique feito no modo padrão
      // (só a arte) — o modo é travado em "com texto" e quem sai é a
      // mensagem do rascunho, nunca o erro de "mensagem vazia" com texto
      // na caixa. Com o checkbox desmarcado e a arte ok, a mensagem
      // efetiva é VAZIA e o aviso sai só com a arte — o texto continua
      // guardado na caixa, sem apagar.
      const effectiveSendMode = resolveOrderNoticeSendMode({
        hasImage: !!selectedImage,
        imageLoadFailed: failedToLoadImage,
        sendWithTextChoice,
      });
      const messageToSend = getOrderNoticeEffectiveMessage(interpolatedMessage, effectiveSendMode.sendWithText);

      // Validação com a mensagem e o modo EFETIVOS: o envio só é
      // bloqueado sem texto E sem imagem (a arte carregada conta como
      // conteúdo). Texto vazio + arte que não carregou = nada para
      // enviar: erro claro em vez de abrir um WhatsApp vazio.
      const error = getOrderNoticeSendError({
        phone: order.customerPhone,
        message: messageToSend,
        hasImage: !!file,
      });
      if (error) {
        toast.error(error);
        return;
      }

      const result = await shareFileOrWhatsApp({
        phone: order.customerPhone,
        message: messageToSend,
        file,
        title: `Aviso do pedido ${order.orderNumber || ''}`.trim(),
        downloadFile: () => {
          if (blob && selectedImage) downloadBlobFile(blob, selectedImage.imageFilename);
        },
      });

      // Feedback honesto: sucesso só quando o compartilhamento/abertura
      // realmente aconteceu; janela bloqueada vira erro com orientação.
      const feedback = resolveShareFeedback(result, { imageLoadFailed: failedToLoadImage });
      if (feedback) {
        if (feedback.tone === 'success') toast.success(feedback.message);
        else toast.error(feedback.message);
      }
    } catch {
      toast.error('Não foi possível concluir o envio do aviso. Tente novamente.');
    } finally {
      setSending(false);
    }
  }

  // Aviso inline de telefone: ausente OU presente mas inválido.
  const phoneWarning = getOrderNoticePhoneWarning(order.customerPhone);

  return (
    <section aria-label="Avisos de WhatsApp do pedido" className="rounded-2xl border border-glass-border bg-card/70 shadow-sm p-4 space-y-4">
      <div className="space-y-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <MessageCircle className="size-4 text-emerald-600" />
          Avisos de WhatsApp
        </h3>
        <p className="text-xs text-muted-foreground">
          Envie um aviso com uma arte para {order.customerName || 'o cliente'}. O texto pode ser ajustado antes de enviar.
        </p>
        {disabled && (
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            Pedido arquivado: desarquive pelo menu Mais ações para enviar avisos.
          </p>
        )}
      </div>

      <div className="space-y-2">
        <Label htmlFor="order-notice-kind" className="text-sm font-medium">Tipo de aviso</Label>
        <Select
          value={selection}
          onValueChange={(value) => setSelection(value)}
          disabled={disabled}
        >
          <SelectTrigger id="order-notice-kind" className="min-h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {selectionOptions.map((option) => (
              <SelectItem key={option.value} value={option.value} className="min-h-11">
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* Havendo sugestão para o pedido, o parágrafo fica SEMPRE
            montado: só a visibilidade muda quando a operadora troca a
            seleção, para a seção nunca deslocar (zero layout shift).
            Sem sugestão, nada é renderizado — sem espaço vazio. */}
        {suggestedSelection !== null && (
          <p
            className={`text-xs text-muted-foreground ${isSuggestionActive ? '' : 'invisible'}`}
            aria-hidden={!isSuggestionActive}
          >
            Sugerido pelo status do pedido
          </p>
        )}
        {/* Falha ao carregar os modelos salvos: a seção degrada para os
            avisos fixos + editor (que seguem funcionando) e avisa aqui,
            discretamente, por que os modelos não apareceram. */}
        {displayedSavedTemplatesLoadState === 'error' && (
          <p className="text-xs text-muted-foreground">
            Não foi possível carregar seus modelos salvos; os avisos fixos continuam disponíveis.
          </p>
        )}
        {/* Modelo salvo selecionado: o texto editado vale só para este
            envio (o modelo não muda) e a exclusão é uma ação discreta,
            com confirmação. */}
        {selectedSavedTemplate && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Modelo salvo — editar o texto vale só para este envio e não altera o modelo.
            </p>
            <Button
              type="button"
              variant="ghost"
              className="min-h-11 text-destructive hover:text-destructive"
              onClick={() => setDeleteTemplateDialogOpen(true)}
              disabled={disabled || deletingTemplate}
            >
              <Trash2 className="size-4 mr-1" />
              Excluir modelo
            </Button>
          </div>
        )}
      </div>

      {/* Slot da arte em altura FIXA: a prévia nunca empurra o restante da
          seção ao trocar de aviso — só o conteúdo do slot muda. A miniatura
          é cortada (object-cover); clicar nela abre a prévia COMPLETA num
          diálogo sobre o modal (pedido do Caio, 2026-12-21: "clicar e ter
          uma prévia para ver a imagem completa"). O clique é um botão de
          verdade que ocupa o slot inteiro (alvo de toque de sobra) e o
          gesto de deslize entre seções não o sequestra: sem arraste, não
          há engate nem supressão de clique no hook do pager. */}
      <div className="h-40 w-full overflow-hidden rounded-xl border border-glass-border">
        {!selectedImage ? (
          <div className="flex h-full w-full items-center justify-center bg-muted text-muted-foreground">
            <PenLine className="size-6" />
          </div>
        ) : imageLoadFailed ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-muted px-3 text-center text-muted-foreground">
            <ImageOff className="size-6" />
            <span className="text-xs">A arte não carregou</span>
          </div>
        ) : preparedImage && preparedImage.imagePath === selectedImage.imagePath ? (
          <button
            type="button"
            onClick={() => setImagePreviewOpen(true)}
            disabled={disabled}
            aria-label={`Ampliar imagem do aviso ${selectedImage.label}`}
            className="relative block h-full w-full cursor-pointer disabled:cursor-default"
          >
            <img
              src={selectedImage.imagePath}
              alt={`Arte do aviso ${selectedImage.label}`}
              className="h-full w-full object-cover"
            />
            <span
              aria-hidden="true"
              className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-sm"
            >
              <ZoomIn className="size-3.5" />
              Ampliar
            </span>
          </button>
        ) : (
          <Skeleton className="h-full w-full rounded-none" />
        )}
      </div>

      {/* Prévia completa da arte (lightbox): diálogo do Radix SOBRE o
          modal do pedido — a pilha é a mesma da nota ilustrada, que já
          abre daqui de dentro: Esc, clique no fundo e o botão X fecham
          SÓ esta prévia e devolvem o foco ao botão da miniatura, sem
          fechar o modal nem tocar no estado da seção (seleção, texto e
          modo de envio ficam como estavam). A imagem aparece INTEIRA
          (object-contain, sem corte) sobre fundo escuro. */}
      {selectedImage && (
        <Dialog open={imagePreviewOpen} onOpenChange={setImagePreviewOpen}>
          <DialogContent
            size="3xl"
            noPadding
            aria-describedby={undefined}
            className="overflow-hidden border-glass-border bg-black shadow-2xl [&_[data-slot=dialog-close]]:bg-black/60 [&_[data-slot=dialog-close]]:text-white [&_[data-slot=dialog-close]]:opacity-100"
          >
            <DialogTitle className="sr-only">
              Arte do aviso {selectedImage.label}
            </DialogTitle>
            <div className="relative flex items-center justify-center">
              <img
                src={selectedImage.imagePath}
                alt={`Arte do aviso ${selectedImage.label}`}
                className="block max-h-[calc(100dvh-2rem)] w-auto max-w-full object-contain sm:max-h-[90dvh]"
              />
              <span
                aria-hidden="true"
                className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-[11px] font-medium whitespace-nowrap text-white backdrop-blur-sm"
              >
                {selectedImage.label}
              </span>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Escolha da arte e envio de imagem só existem no editor e nos
          fixos: com um MODELO SALVO selecionado, a arte é a do próprio
          modelo (ou nenhuma) e este bloco inteiro some. */}
      {!selectedSavedTemplate && (
      <div className="space-y-2">
        <Label htmlFor="order-notice-image" className="text-sm font-medium">Imagem do aviso personalizado</Label>
        <Select
          value={imageSelectValue}
          onValueChange={handleCustomImageChoiceChange}
          disabled={disabled || !isCustomEditor}
        >
          <SelectTrigger id="order-notice-image" className="min-h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['none', ...ORDER_NOTICE_KINDS] as OrderNoticeImageChoice[]).map((choice) => (
              <SelectItem key={choice} value={choice} className="min-h-11">
                {choice === 'none' ? 'Sem imagem' : ORDER_NOTICE_DEFINITIONS[choice].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* Envio de imagem própria: só no Personalizado. A imagem enviada
            vira a arte do aviso (substituindo a arte oficial do menu
            acima); ela é otimizada e guardada uma única vez no bucket,
            identificada pelo hash do conteúdo. */}
        {isCustomEditor && (
          <div className="space-y-1.5">
            <input
              ref={customImageInputRef}
              id="order-notice-custom-image-file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleCustomImageUpload}
              disabled={disabled || customImageUploading || savingTemplate}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => customImageInputRef.current?.click()}
                disabled={disabled || customImageUploading || savingTemplate}
              >
                {customImageUploading ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <Upload className="size-4 mr-2" />
                )}
                {customUploadedImage ? 'Trocar imagem' : 'Enviar imagem'}
              </Button>
              {customUploadedImage && (
                <>
                  <span className="text-xs font-medium text-foreground">Imagem personalizada ativa</span>
                  <Button
                    type="button"
                    variant="ghost"
                    className="min-h-11"
                    onClick={() => {
                      setCustomUploadedImage(null);
                      customImageFileRef.current = null;
                    }}
                    disabled={disabled || customImageUploading || savingTemplate}
                  >
                    <X className="size-4 mr-1" />
                    Remover
                  </Button>
                </>
              )}
            </div>
            {customUploadedImage && (
              <p className="text-xs text-muted-foreground">
                A imagem enviada substitui a arte oficial escolhida acima. Escolher uma arte no menu a descarta.
              </p>
            )}
            {customImageError && (
              <p className="text-xs text-destructive">{customImageError}</p>
            )}
          </div>
        )}
      </div>
      )}

      {/* Salvar como modelo: só no editor ("Novo personalizado…"). O
          modelo guarda o texto como digitado (com as variáveis) e a
          imagem ENVIADA — a arte oficial escolhida no menu acima NÃO
          entra no modelo. Salvar é opcional: dá para só enviar, sem
          salvar, como sempre foi. */}
      {isCustomEditor && (
        <div className="space-y-2 rounded-xl border border-glass-border bg-muted/40 p-3">
          <Label htmlFor="order-notice-template-name" className="text-sm font-medium">
            Salvar como modelo
          </Label>
          <Input
            id="order-notice-template-name"
            value={newTemplateName}
            onChange={(event) => {
              // Nome travado durante o salvamento DESTA tela, como o
              // texto (ver isSaveInFlightForDisplayedOrder): o campo já
              // fica desabilitado e a guarda impede a edição por
              // qualquer outro caminho.
              if (isSaveInFlightForDisplayedOrder()) return;
              setNewTemplateName(event.target.value);
            }}
            placeholder="Ex.: Natal, Dia das Mães, Volta às aulas"
            maxLength={SAVED_ORDER_NOTICE_NAME_MAX_LENGTH}
            disabled={disabled || isSaveInFlightForDisplayedOrder()}
            className="min-h-11"
          />
          <p className="text-xs text-muted-foreground">
            O modelo guarda o texto e a imagem enviada acima. Depois de salvo, ele aparece na lista
            pelo nome, para você e sua equipe, em qualquer pedido.
          </p>
          {customImageUploading && (
            <p className="text-xs text-muted-foreground">
              Aguarde o envio da imagem terminar para salvar o modelo com ela.
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => void handleSaveTemplate()}
            disabled={disabled || savingTemplate || customImageUploading}
          >
            {savingTemplate ? (
              <Loader2 className="size-4 mr-2 animate-spin" />
            ) : (
              <Save className="size-4 mr-2" />
            )}
            Salvar modelo
          </Button>
          {saveTemplateError && (
            <p className="text-xs text-destructive">{saveTemplateError}</p>
          )}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Checkbox
            id="order-notice-send-with-text"
            checked={sendMode.sendWithText}
            disabled={disabled || sendMode.lockReason !== null}
            onCheckedChange={(checked) => setSendWithTextChoice(checked === true)}
          />
          <Label htmlFor="order-notice-send-with-text" className="min-h-11 flex-1 cursor-pointer">
            Enviar com o texto
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">{sendMode.hint}</p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="order-notice-message" className="text-sm font-medium">
            Mensagem do aviso
          </Label>
          <Badge variant="outline" className="text-[11px]">{sendMode.badgeLabel}</Badge>
        </div>
        <Textarea
          id="order-notice-message"
          value={isCustomEditor ? customText : currentMessage}
          onChange={(event) => handleMessageChange(event.target.value)}
          // No editor, o salvamento em voo DESTA tela também trava a
          // caixa (ver isSaveInFlightForDisplayedOrder): sem a trava,
          // digitar na espera era descartado em silêncio pela
          // conclusão do salvamento.
          disabled={disabled || !sendMode.sendWithText || isSaveInFlightForDisplayedOrder()}
          rows={6}
          placeholder={
            isCustomEditor
              ? 'Escreva a mensagem do aviso. Você pode usar {nome}, {produto}, {valor} e {data de entrega}.'
              : undefined
          }
          className={`text-sm ${!sendMode.sendWithText ? 'bg-muted/40' : ''}`}
        />
        {isCustomEditor && sendMode.sendWithText && customText.trim() && (
          <div className="rounded-xl border border-glass-border bg-muted/40 p-3">
            <p className="mb-1 text-[11px] font-medium text-muted-foreground">Pré-visualização com os dados do pedido</p>
            <p className="whitespace-pre-wrap text-sm text-foreground">{currentMessage}</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Variáveis disponíveis: {'{nome}'}, {'{produto}'}, {'{valor}'} e {'{data de entrega}'}.{' '}
          Os textos padrão dos avisos fixos podem ser editados em Configurações &gt; Template de Mensagens do WhatsApp.
        </p>
      </div>

      {phoneWarning && (
        <p className="text-xs text-destructive">{phoneWarning}</p>
      )}

      <Button
        type="button"
        onClick={handleSend}
        disabled={sending || disabled}
        className="min-h-12 w-full bg-emerald-600 text-white hover:bg-emerald-700 sm:w-auto"
      >
        {sending ? <Loader2 className="size-4 mr-2 animate-spin" /> : <MessageCircle className="size-4 mr-2" />}
        Enviar aviso no WhatsApp
      </Button>

      {/* Confirmação de exclusão do modelo salvo: mesma pilha de diálogos
          do restante do modal. Excluir apaga o modelo e a cópia da imagem
          dele no bucket (caminho exclusivo do modelo); não afeta envios
          já feitos. */}
      <AlertDialog open={deleteTemplateDialogOpen} onOpenChange={setDeleteTemplateDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir o modelo “{selectedSavedTemplate?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              O modelo salvo será apagado e some da lista de avisos para você e sua equipe.
              Isso não afeta os avisos já enviados.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingTemplate}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deletingTemplate}
              onClick={(event) => {
                event.preventDefault();
                void handleDeleteTemplate();
              }}
            >
              {deletingTemplate ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
              Excluir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
