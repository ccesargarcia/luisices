import React, { useState, useEffect, useRef } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
  DialogDescription,
} from '../ui/dialog';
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
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Switch } from '../ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import {
  Store,
  Sparkles,
  Loader2,
  Globe,
  Tag,
  Clock,
  CheckCircle2,
  Eye,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../../../contexts/AuthContext';
import { StoreProduct } from '../../types';
import { firebaseStoreProductService, type StoreProductGallerySaveIntent } from '../../../services/firebaseStoreProductService';
import { firebaseStorageService } from '../../../services/firebaseStorageService';
import { FormattedDescription } from '../FormattedDescription';
import { optimizeImageForAi } from '../../utils/imageOptimizer';
import { secureRandomId } from '../../utils/random';
import { StoreProductGalleryEditor, type StoreProductGalleryDraftImage } from './StoreProductGalleryEditor';

const MANUAL_FILL_MESSAGE = 'O preenchimento será realizado manualmente.';

interface PendingAiPrompt {
  reason: 'add' | 'cover';
  targetKey: string;
  file: File | null;
  url: string;
  addedCount?: number;
}

function parsePriceInput(raw: string): string {
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return '';
  const num = parseInt(digits, 10) / 100;
  return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function priceInputToFloat(display: string): number {
  return parseFloat(display.replace(/\./g, '').replace(',', '.')) || 0;
}

interface StoreProductFormState {
  name: string;
  price: string;
  category: string;
  description: string;
  leadTimeDays: string;
  badge: string;
  isCustomizable: boolean;
  active: boolean;
  status: "active" | "paused" | "hidden";
}

function emptyForm(): StoreProductFormState {
  return {
    name: '',
    price: '',
    category: '',
    description: '',
    leadTimeDays: '5',
    badge: '',
    isCustomizable: true,
    active: true,
    status: "active",
  };
}

function formFromStoreProduct(p: StoreProduct): StoreProductFormState {
  return {
    name: p.name,
    price: p.price.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    category: p.category || '',
    description: p.description || '',
    leadTimeDays: String(p.leadTimeDays ?? 5),
    badge: p.badge || '',
    isCustomizable: p.isCustomizable !== false,
    active: p.active !== false,
    status: p.status || (p.active === false ? "hidden" : "active"),
  };
}

// ─── Modal de Criação / Edição de Produto da Lojinha ─────────────────────────
export interface StoreProductDialogProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing?: StoreProduct | null;
  existingCategories: string[];
  onProductStatusSave?: (
    productId: string,
    status: 'active' | 'paused' | 'hidden',
  ) => { commit: () => void; finish: () => void };
  onProductSaved?: (productId: string, productName?: string) => void;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = reader.result as string;
      const base64 = res.includes(",") ? res.split(",")[1] : res;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function StoreProductDialog({ open, onOpenChange, editing, existingCategories, onProductStatusSave, onProductSaved }: StoreProductDialogProps) {
  const { userProfile } = useAuth();
  const isAdmin = userProfile?.role === "admin";
  const canUseAi = isAdmin || userProfile?.permissions?.aiCopilot === true;
  const canManageStorePhotos = isAdmin
    || userProfile?.permissions?.store === true
    || userProfile?.permissions?.storeProducts?.edit === true
    || (!editing && userProfile?.permissions?.storeProducts?.create === true);

  const [form, setForm] = useState<StoreProductFormState>(editing ? formFromStoreProduct(editing) : emptyForm());
  const [saving, setSaving] = useState(false);
  const saveLockRef = useRef(false);
  const [analyzingWithAi, setAnalyzingWithAi] = useState(false);
  const [pendingAiPrompt, setPendingAiPrompt] = useState<PendingAiPrompt | null>(null);
  const [manualFillNotice, setManualFillNotice] = useState<{ kind: 'info' | 'error'; message: string } | null>(null);
  const aiLockRef = useRef(false);
  const dialogSessionRef = useRef(0);
  const declinedPromptKeysRef = useRef(new Set<string>());
  const aiPromptActionTakenRef = useRef(false);
  const [descTab, setDescTab] = useState<"editor" | "preview">("editor");
  const [galleryImages, setGalleryImages] = useState<StoreProductGalleryDraftImage[]>([]);
  const [galleryTouched, setGalleryTouched] = useState(false);
  const [galleryBaseRevision, setGalleryBaseRevision] = useState(0);
  const [galleryOperationId, setGalleryOperationId] = useState(() => secureRandomId(32));
  const [galleryConflict, setGalleryConflict] = useState(false);
  const [galleryUploadProgress, setGalleryUploadProgress] = useState<string | null>(null);
  const [createDraftProductId, setCreateDraftProductId] = useState<string | null>(null);
  const [isCustomCategory, setIsCustomCategory] = useState<boolean>(false);
  const initialFormRef = useRef<StoreProductFormState>(emptyForm());
  const galleryCommitAttemptedRef = useRef(false);
  const galleryConflictRef = useRef(false);
  const lastGalleryCommitSignatureRef = useRef('');
  const lastGalleryCommitImagesRef = useRef<Array<{ id: string; url: string; storagePath: string | null }> | null>(null);
  // Intenção de salvamento (Núcleo A, item 15): a tentativa de commit da
  // galeria congela operationId + revisão base + payload-alvo; o retry da
  // MESMA intenção (assinatura idêntica) reenvia o payload congelado em
  // vez de reconstruir a lista do estado atual.
  const lastGalleryCommitPayloadRef = useRef<{
    signature: string;
    intent: StoreProductGallerySaveIntent;
    updates: Partial<StoreProduct>;
  } | null>(null);
  const galleryBaseImagesRef = useRef<Array<{ id: string; url: string; storagePath: string | null }>>([]);
  const wasOpenRef = useRef(false);
  const previousEditingIdRef = useRef<string | null>(null);
  const editingRef = useRef(editing);
  const existingCategoriesRef = useRef(existingCategories);
  editingRef.current = editing;
  existingCategoriesRef.current = existingCategories;
  const editingProductId = editing?.id ?? null;

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      dialogSessionRef.current += 1;
      aiLockRef.current = false;
      setPendingAiPrompt(null);
      setManualFillNotice(null);
      declinedPromptKeysRef.current.clear();
      return;
    }

    const shouldInitialize = !wasOpenRef.current || previousEditingIdRef.current !== editingProductId;
    wasOpenRef.current = true;
    previousEditingIdRef.current = editingProductId;
    if (!shouldInitialize) return;

    dialogSessionRef.current += 1;
    aiLockRef.current = false;
    setPendingAiPrompt(null);
    setManualFillNotice(null);
    declinedPromptKeysRef.current.clear();
    if (editingProductId === null) setCreateDraftProductId(null);
    const currentEditing = editingRef.current;
    const categories = existingCategoriesRef.current;
    const initial = currentEditing ? formFromStoreProduct(currentEditing) : emptyForm();
    if (!currentEditing && categories.length > 0 && !initial.category) {
      initial.category = categories[0];
    }
    initialFormRef.current = { ...initial };
    galleryCommitAttemptedRef.current = false;
    galleryConflictRef.current = false;
    lastGalleryCommitSignatureRef.current = '';
    lastGalleryCommitPayloadRef.current = null;
    setForm(initial);
    const normalizedImages = currentEditing?.images?.length
      ? currentEditing.images.slice(0, 6).map((image, index) => ({
        key: image.id || `stored-${index}`,
        id: image.id,
        url: image.url,
        storagePath: image.storagePath,
      }))
      : (currentEditing?.imageUrl ? [{
        key: `legacy-${currentEditing.id}`,
        id: `legacy-${secureRandomId(16)}`,
        url: currentEditing.imageUrl,
        storagePath: null,
      }] : []);
    galleryBaseImagesRef.current = normalizedImages.map(({ id, url, storagePath }) => ({ id: id || '', url, storagePath: storagePath ?? null }));
    lastGalleryCommitImagesRef.current = null;
    setGalleryImages(normalizedImages);
    setGalleryTouched(false);
    setGalleryBaseRevision(currentEditing?.galleryRevision ?? 0);
    setGalleryOperationId(secureRandomId(32));
    setGalleryConflict(false);
    setGalleryUploadProgress(null);
    setDescTab("editor");
    setAnalyzingWithAi(false);

    if (categories.length === 0) {
      setIsCustomCategory(true);
    } else if (currentEditing?.category && !categories.includes(currentEditing.category)) {
      setIsCustomCategory(true);
    } else {
      setIsCustomCategory(false);
    }
  }, [open, editingProductId]);

  useEffect(() => {
    if (!open || !editingProductId || !galleryTouched) return;
    if ((editing?.galleryRevision ?? 0) !== galleryBaseRevision) setGalleryConflict(true);
  }, [open, editingProductId, editing?.galleryRevision, galleryTouched, galleryBaseRevision]);

  async function runAiAnalysis(source?: { file?: File | null; url?: string | null }) {
    if (saving || aiLockRef.current) return;
    const cover = galleryImages[0];
    const targetFile = source?.file !== undefined ? source.file : cover?.file ?? null;
    const targetUrl = source?.url !== undefined ? source.url : cover?.url ?? null;

    if (!targetFile && !targetUrl) {
      toast.info("Selecione uma foto primeiro para a IA analisar.");
      return;
    }

    if (!canUseAi) {
      toast.error("Seu usuário não possui permissão para utilizar recursos de IA.");
      return;
    }

    const session = dialogSessionRef.current;
    aiLockRef.current = true;
    setManualFillNotice(null);
    setAnalyzingWithAi(true);
    try {
      let imageBase64: string | undefined;
      let mimeType: string | undefined;

      if (targetFile) {
        const normalized = await firebaseStorageService.prepareStoreProductPhoto(targetFile);
        const optimized = await optimizeImageForAi(normalized);
        imageBase64 = await fileToBase64(optimized);
        mimeType = optimized.type;
      }

      const suggestion = await firebaseStoreProductService.enrichStoreProductWithAi({
        imageBase64,
        mimeType,
        imageUrl: !targetFile && targetUrl ? targetUrl : undefined,
        currentName: form.name,
        currentCategory: form.category,
        currentDescription: form.description,
      });

      if (dialogSessionRef.current !== session) return;

      setForm((prev) => {
        const next = { ...prev };
        if (suggestion.name && (!prev.name.trim() || prev.name.length < 5 || !editing)) {
          next.name = suggestion.name;
        }
        if (suggestion.category) {
          next.category = suggestion.category;
          if (!existingCategories.includes(suggestion.category)) {
            setIsCustomCategory(true);
          }
        }
        if (suggestion.description) {
          next.description = suggestion.description;
        }
        if (suggestion.badge && !prev.badge) {
          next.badge = suggestion.badge;
        }
        if (suggestion.leadTimeDays && (!prev.leadTimeDays || prev.leadTimeDays === "5")) {
          next.leadTimeDays = String(suggestion.leadTimeDays);
        }
        return next;
      });

      toast.success("Foto analisada e dados preenchidos com IA! ✨");
    } catch (err: any) {
      if (dialogSessionRef.current !== session) return;
      console.error("Erro na análise por IA:", err);
      const reason = err?.message || "Não foi possível analisar a foto com IA.";
      const message = `${reason} ${MANUAL_FILL_MESSAGE}`;
      setManualFillNotice({ kind: 'error', message });
      toast.error(message);
    } finally {
      if (dialogSessionRef.current === session) {
        aiLockRef.current = false;
        setAnalyzingWithAi(false);
      }
    }
  }

  function requestAiPrompt(prompt: PendingAiPrompt) {
    if (!canUseAi || saving || aiLockRef.current) return;
    const dedupeKey = `${prompt.reason}:${prompt.targetKey}`;
    if (declinedPromptKeysRef.current.has(dedupeKey)) return;
    aiPromptActionTakenRef.current = false;
    setPendingAiPrompt(prompt);
  }

  function handleConfirmAiPrompt() {
    if (!pendingAiPrompt || aiPromptActionTakenRef.current) return;
    aiPromptActionTakenRef.current = true;
    const target = pendingAiPrompt;
    setPendingAiPrompt(null);
    runAiAnalysis({ file: target.file, url: target.url });
  }

  function handleDeclineAiPrompt() {
    if (!pendingAiPrompt || aiPromptActionTakenRef.current) return;
    aiPromptActionTakenRef.current = true;
    declinedPromptKeysRef.current.add(`${pendingAiPrompt.reason}:${pendingAiPrompt.targetKey}`);
    setPendingAiPrompt(null);
    setManualFillNotice({ kind: 'info', message: MANUAL_FILL_MESSAGE });
    toast.info(MANUAL_FILL_MESSAGE);
  }

  function handleGalleryChange(nextImages: StoreProductGalleryDraftImage[]) {
    const prevKeys = new Set(galleryImages.map((image) => image.key));
    const addedImages = nextImages.filter((image) => !prevKeys.has(image.key));
    setGalleryImages(nextImages);
    setGalleryTouched(true);
    galleryConflictRef.current = false;
    setGalleryConflict(false);
    if (addedImages.length > 0) {
      const target = addedImages[0];
      requestAiPrompt({
        reason: 'add',
        targetKey: target.key,
        file: target.file ?? null,
        url: target.url,
        addedCount: addedImages.length,
      });
    }
  }

  function handleGalleryCoverChange(newCover: StoreProductGalleryDraftImage) {
    requestAiPrompt({
      reason: 'cover',
      targetKey: newCover.key,
      file: newCover.file ?? null,
      url: newCover.url,
    });
  }

  async function handleResolveGalleryConflict() {
    const productId = editing?.id || createDraftProductId;
    if (!productId) return;
    try {
      const latest = await firebaseStoreProductService.getStoreProduct(productId);
      if (!latest) throw new Error('O produto não existe mais.');
      galleryBaseImagesRef.current = (latest.images || []).map(({ id, url, storagePath }) => ({ id: id || '', url, storagePath: storagePath ?? null }));
      setGalleryBaseRevision(latest.galleryRevision ?? 0);
      galleryCommitAttemptedRef.current = false;
      lastGalleryCommitSignatureRef.current = '';
      lastGalleryCommitImagesRef.current = null;
      setGalleryOperationId(secureRandomId(32));
      galleryConflictRef.current = false;
      setGalleryConflict(false);
      toast.info('Rascunho preservado. Ao salvar, sua galeria substituirá a versão atual do produto.');
    } catch (error: any) {
      toast.error(error?.message || 'Não foi possível carregar a versão atual da galeria.');
    }
  }

  function handleInsertTemplate(snippet: string) {
    setForm((prev) => ({
      ...prev,
      description: prev.description ? `${prev.description}\n${snippet}` : snippet,
    }));
  }

  async function handleSave() {
    if (saveLockRef.current) return;
    if (!form.name.trim()) {
      toast.error("Informe o nome do produto");
      return;
    }

    const priceVal = priceInputToFloat(form.price);
    if (!form.price || isNaN(priceVal) || priceVal <= 0) {
      toast.error("Informe um valor de venda válido para o produto");
      return;
    }

    saveLockRef.current = true;
    setSaving(true);
    setGalleryUploadProgress(null);
    let statusCoord: { commit: () => void; finish: () => void } | undefined;
    try {
      const payload: Partial<StoreProduct> = {
        name: form.name.trim(),
        price: priceVal,
        category: form.category.trim() || "Geral",
        description: form.description.trim() || undefined,
        leadTimeDays: parseInt(form.leadTimeDays, 10) || 5,
        badge: form.badge.trim() || undefined,
        isCustomizable: form.isCustomizable,
        active: form.status !== 'hidden',
        status: form.status,
      };
      const changedPayload: Partial<StoreProduct> = {};
      const initialForm = initialFormRef.current;
      if (form.name !== initialForm.name) changedPayload.name = payload.name;
      if (form.price !== initialForm.price) changedPayload.price = payload.price;
      if (form.category !== initialForm.category) changedPayload.category = payload.category;
      if (form.description !== initialForm.description) changedPayload.description = payload.description;
      if (form.leadTimeDays !== initialForm.leadTimeDays) changedPayload.leadTimeDays = payload.leadTimeDays;
      if (form.badge !== initialForm.badge) changedPayload.badge = payload.badge;
      if (form.isCustomizable !== initialForm.isCustomizable) changedPayload.isCustomizable = payload.isCustomizable;
      if (form.status !== initialForm.status) {
        changedPayload.status = payload.status;
        changedPayload.active = payload.active;
      }

      if (editing && changedPayload.status !== undefined) {
        statusCoord = onProductStatusSave?.(editing.id, changedPayload.status);
      }
      let prodId = editing?.id;
      let commitUpdates: Partial<StoreProduct> = {};
      let baseRevisionForCommit = galleryBaseRevision;
      if (editing) {
        if (!galleryTouched) await firebaseStoreProductService.updateStoreProduct(editing.id, changedPayload);
      } else {
        if (createDraftProductId) {
          const recovered = await firebaseStoreProductService.getStoreProductDraft(createDraftProductId);
          if (recovered) {
            prodId = recovered.id;
            const recoveredChanges: Partial<StoreProduct> = {};
            if (payload.name !== recovered.name) recoveredChanges.name = payload.name;
            if (payload.price !== recovered.price) recoveredChanges.price = payload.price;
            if (payload.category !== recovered.category) recoveredChanges.category = payload.category;
            if ((payload.description || '') !== (recovered.description || '')) recoveredChanges.description = payload.description;
            if (payload.leadTimeDays !== recovered.leadTimeDays) recoveredChanges.leadTimeDays = payload.leadTimeDays;
            if ((payload.badge || undefined) !== (recovered.badge || undefined)) recoveredChanges.badge = payload.badge;
            if (payload.isCustomizable !== recovered.isCustomizable) recoveredChanges.isCustomizable = payload.isCustomizable;
            if (payload.status !== recovered.status) {
              recoveredChanges.status = payload.status;
              recoveredChanges.active = payload.active;
            }
            if (galleryTouched) commitUpdates = recoveredChanges;
            else if (Object.keys(recoveredChanges).length) await firebaseStoreProductService.updateStoreProduct(recovered.id, recoveredChanges);
            baseRevisionForCommit = recovered.galleryRevision ?? 0;
            setGalleryBaseRevision(baseRevisionForCommit);
            galleryBaseImagesRef.current = (recovered.images || []).map(({ id, url, storagePath }) => ({ id, url, storagePath: storagePath ?? null }));
          }
        }
        if (!prodId) {
          const stableDraftId = createDraftProductId || secureRandomId(24);
          if (!createDraftProductId) setCreateDraftProductId(stableDraftId);
          const created = await firebaseStoreProductService.createStoreProduct(payload, stableDraftId);
          prodId = created.id;
          baseRevisionForCommit = created.galleryRevision ?? 0;
          setGalleryBaseRevision(baseRevisionForCommit);
          galleryBaseImagesRef.current = (created.images || []).map(({ id, url, storagePath }) => ({ id, url, storagePath: storagePath ?? null }));
        }
      }

      if (galleryTouched && prodId) {
        if (galleryConflictRef.current) throw new Error('A galeria mudou em outra sessão. Revise o aviso para confirmar como deseja salvar.');
        if (editing) commitUpdates = changedPayload;
        const requestSignature = JSON.stringify({
          images: galleryImages.map((image) => ({
            key: image.key,
            id: image.id,
            url: image.url,
            storagePath: image.storagePath,
            file: image.file ? { name: image.file.name, size: image.file.size, lastModified: image.file.lastModified, type: image.file.type } : undefined,
          })),
          updates: editing ? changedPayload : payload,
        });
        const retryingSameAttempt = galleryCommitAttemptedRef.current
          && lastGalleryCommitSignatureRef.current === requestSignature
          && lastGalleryCommitPayloadRef.current?.signature === requestSignature;
        let operationId = retryingSameAttempt ? lastGalleryCommitPayloadRef.current!.intent.operationId : galleryOperationId;
        if (galleryCommitAttemptedRef.current && !retryingSameAttempt) {
          operationId = secureRandomId(32);
          setGalleryOperationId(operationId);
        }
        const finalImages: Array<{ id: string; url: string; storagePath: string | null }> = [];
        if (retryingSameAttempt) {
          finalImages.push(...lastGalleryCommitPayloadRef.current!.intent.images);
          commitUpdates = lastGalleryCommitPayloadRef.current!.updates;
        } else {
          for (let index = 0; index < galleryImages.length; index += 1) {
            const image = galleryImages[index];
            setGalleryUploadProgress(`Preparando foto ${index + 1} de ${galleryImages.length}…`);
            if (image.file) {
              finalImages.push(await firebaseStoreProductService.stageStoreProductGalleryPhoto(prodId, image.file));
            } else if (image.id) {
              finalImages.push({ id: image.id, url: image.url, storagePath: image.storagePath ?? null });
            }
          }
        }
        let expectedGalleryRevision = retryingSameAttempt
          ? lastGalleryCommitPayloadRef.current!.intent.expectedGalleryRevision
          : baseRevisionForCommit;
        if (galleryCommitAttemptedRef.current && !retryingSameAttempt) {
          const latest = await firebaseStoreProductService.getStoreProduct(prodId);
          if (!latest) throw new Error('O produto não existe mais. Reabra a loja e tente novamente.');
          const latestImages = (latest.images || []).map(({ id, url, storagePath }) => ({ id: id || '', url, storagePath: storagePath ?? null }));
          const normalizeImages = (images: typeof latestImages) => JSON.stringify(images.map(({ id, url, storagePath }) => ({ id, url, storagePath })));
          const matchesLastAttempt = lastGalleryCommitImagesRef.current && normalizeImages(latestImages) === normalizeImages(lastGalleryCommitImagesRef.current);
          const matchesBase = normalizeImages(latestImages) === normalizeImages(galleryBaseImagesRef.current);
          if (!matchesLastAttempt && !matchesBase) {
            galleryConflictRef.current = true;
            setGalleryConflict(true);
            throw new Error('A galeria mudou em outra sessão. Suas fotos continuam no rascunho; atualize o produto antes de tentar salvar.');
          }
          expectedGalleryRevision = latest.galleryRevision ?? 0;
          setGalleryBaseRevision(expectedGalleryRevision);
          galleryBaseImagesRef.current = latestImages;
        }
        setGalleryUploadProgress('Salvando a galeria…');
        galleryCommitAttemptedRef.current = true;
        lastGalleryCommitSignatureRef.current = requestSignature;
        lastGalleryCommitImagesRef.current = finalImages;
        lastGalleryCommitPayloadRef.current = {
          signature: requestSignature,
          intent: {
            operationId,
            expectedGalleryRevision,
            images: finalImages,
          },
          updates: commitUpdates,
        };
        await firebaseStoreProductService.commitStoreProductGallery(
          prodId,
          expectedGalleryRevision,
          finalImages,
          operationId,
          commitUpdates,
        );
        galleryCommitAttemptedRef.current = false;
      }

      statusCoord?.commit();
      const wroteChanges = !editing || galleryTouched || Object.keys(changedPayload).length > 0;
      if (wroteChanges && prodId) {
        onProductSaved?.(prodId, payload.name);
      }
      toast.success(editing ? "Produto da vitrine atualizado!" : "Produto publicado na vitrine da lojinha!");
      onOpenChange(false);
    } catch (err: any) {
      console.error(err);
      const errorCode = String(err?.code || '');
      if (errorCode === 'aborted' || errorCode === 'functions/aborted') {
        galleryConflictRef.current = true;
        setGalleryConflict(true);
        toast.error('Outra sessão alterou a galeria. Seu rascunho continua aberto; revise o aviso para tentar salvar.');
      } else {
        toast.error(err?.message || "Erro ao salvar produto da lojinha");
      }
    } finally {
      statusCoord?.finish();
      saveLockRef.current = false;
      setSaving(false);
      setGalleryUploadProgress(null);
    }
  }

  return (
    <>
    <Dialog open={open} canClose={() => !saveLockRef.current} onOpenChange={(nextOpen) => {
      if (saveLockRef.current && !nextOpen) {
        toast.warning('Aguarde o salvamento do produto terminar.');
        return;
      }
      onOpenChange(nextOpen);
    }}>
      <DialogContent size="lg" noPadding hideClose={saving} aria-busy={saving} className="max-h-[90dvh] flex flex-col overflow-hidden">        <DialogHeader className="p-4 sm:p-6 pb-3 border-b border-border">
          <DialogTitle className="flex items-center gap-2">
            <Store className="size-5 text-primary" />
            {editing ? "Editar Produto da Lojinha" : "Novo Produto da Lojinha"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Este produto ficará visível no catálogo online para seus clientes realizarem encomendas.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="p-4 sm:p-6 space-y-4">
          <fieldset disabled={saving} className="contents" aria-label="Campos do produto">
          {/* Galeria de fotos da vitrine */}          <div className="space-y-2">
            <StoreProductGalleryEditor
              images={galleryImages}
              disabled={saving || !canManageStorePhotos}
              canClose={() => !saveLockRef.current}
              onChange={handleGalleryChange}
              onCoverChange={handleGalleryCoverChange}
            />
            {galleryUploadProgress && (
              <p className="text-xs text-muted-foreground" role="status" aria-live="polite">{galleryUploadProgress}</p>
            )}
            {galleryConflict && (
              <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
                <p>Outra sessão alterou a galeria. Seu rascunho continua aqui. Se prosseguir, sua ordem e seleção substituirão a versão atual.</p>
                <Button type="button" variant="outline" size="sm" disabled={saving} onClick={handleResolveGalleryConflict} className="min-h-11 border-destructive/40 text-destructive">
                  Manter meu rascunho e tentar salvar
                </Button>
              </div>
            )}
            {manualFillNotice && (
              <div
                role={manualFillNotice.kind === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={
                  manualFillNotice.kind === 'error'
                    ? 'rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive'
                    : 'rounded-lg border border-border bg-muted/60 p-3 text-xs text-muted-foreground'
                }
              >
                {manualFillNotice.message}
              </div>
            )}
            <div className="space-y-2 text-xs text-muted-foreground">
                <p className="font-medium text-foreground">Dica para boa conversão:</p>
                <p className="text-[11px]">Use fotos nítidas e bem iluminadas. A primeira foto aparece na vitrine.</p>

                {canUseAi && galleryImages.length > 0 && (
                  <div className="pt-0.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={saving || analyzingWithAi}
                      onClick={() => runAiAnalysis()}
                      className="h-7 text-[11px] gap-1.5 bg-primary/5 border-primary/20 text-primary hover:bg-primary/10 font-semibold cursor-pointer"
                    >
                      {analyzingWithAi ? (
                        <>
                          <Loader2 size={12} className="animate-spin text-primary" />
                          <span>Analisando foto com IA...</span>
                        </>
                      ) : (
                        <>
                          <Sparkles size={12} className="text-primary" />
                          <span>Analisar foto e preencher com IA</span>
                        </>
                      )}
                    </Button>
                  </div>
                )}

            </div>
            {!canManageStorePhotos && (
              <p className="text-[11px] text-muted-foreground">
                Para editar produtos existentes, é necessária permissão de edição. Na criação, a permissão de criação permite enviar a primeira galeria.
              </p>
            )}
          </div>

          {/* Nome do Produto */}
          <div className="space-y-1.5">
            <Label htmlFor="sp-name" className="text-xs font-semibold">Nome comercial na vitrine *</Label>
            <Input
              id="sp-name"
              placeholder="Ex: Tubo Lata Floral 7x10 com Laço de Cetim"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>

          {/* Categoria & Preço */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="sp-category" className="text-xs font-semibold">Categoria</Label>
                {existingCategories.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !isCustomCategory;
                      setIsCustomCategory(next);
                      if (next) {
                        setForm((prev) => ({ ...prev, category: "" }));
                      } else {
                        setForm((prev) => ({ ...prev, category: existingCategories[0] || "" }));
                      }
                    }}
                    className="text-[11px] text-primary hover:underline font-medium cursor-pointer"
                  >
                    {isCustomCategory ? "← Escolher existente" : "+ Nova categoria"}
                  </button>
                )}
              </div>

              {isCustomCategory || existingCategories.length === 0 ? (
                <div className="space-y-1">
                  <Input
                    id="sp-category"
                    placeholder="Digite o nome da nova categoria..."
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    autoFocus={isCustomCategory && existingCategories.length > 0}
                  />
                  {existingCategories.length > 0 && (
                    <p className="text-[10px] text-muted-foreground leading-tight">
                      Ficará salva no dropdown para futuros cadastros.
                    </p>
                  )}
                </div>
              ) : (
                <Select
                  value={form.category || undefined}
                  onValueChange={(val) => {
                    if (val === "__new__") {
                      setIsCustomCategory(true);
                      setForm({ ...form, category: "" });
                    } else {
                      setForm({ ...form, category: val });
                    }
                  }}
                >
                  <SelectTrigger id="sp-category" className="w-full h-9 text-xs">
                    <SelectValue placeholder="Selecione uma categoria..." />
                  </SelectTrigger>
                  <SelectContent>
                    {existingCategories.map((c) => (
                      <SelectItem key={c} value={c} className="text-xs">{c}</SelectItem>
                    ))}
                    <SelectItem value="__new__" className="text-primary font-medium text-xs cursor-pointer">
                      ➕ Cadastrar nova categoria...
                    </SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sp-price" className="text-xs font-semibold">Preço de Venda (R$) *</Label>
              <Input
                id="sp-price"
                placeholder="0,00"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: parsePriceInput(e.target.value) })}
                className="font-bold text-primary"
              />
            </div>
          </div>

          {/* Descrição Comercial com Suporte Rico a Formatação & Prévia */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="sp-desc" className="text-xs font-semibold">Descrição para o cliente</Label>
              <div className="flex items-center gap-1 bg-muted/60 p-0.5 rounded-lg border border-border/60">
                <button
                  type="button"
                  onClick={() => setDescTab("editor")}
                  className={`px-2 py-0.5 text-[10px] font-semibold rounded-md transition-colors cursor-pointer ${
                    descTab === "editor" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  ✏️ Editor
                </button>
                <button
                  type="button"
                  onClick={() => setDescTab("preview")}
                  className={`px-2 py-0.5 text-[10px] font-semibold rounded-md transition-colors cursor-pointer flex items-center gap-1 ${
                    descTab === "preview" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Eye size={11} /> Prévia Formatada
                </button>
              </div>
            </div>

            {descTab === "editor" ? (
              <div className="space-y-1.5">
                <Textarea
                  id="sp-desc"
                  rows={5}
                  placeholder="Descreva acabamentos, materiais, ocasiões e encantos da peça...&#10;&#10;✨ Perfeita para:&#10;- Lembrancinhas e aniversários&#10;&#10;🎀 Detalhes do produto:&#10;- Acabamento com laço de cetim&#10;- Destaques em **negrito**"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="font-mono text-xs leading-relaxed"
                />

                {/* Atalhos rápidos de formatação */}
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5 text-[10px]">
                  <span className="text-muted-foreground font-medium">Atalhos rápidos:</span>
                  <button
                    type="button"
                    onClick={() => handleInsertTemplate("✨ Perfeita para:\n- ")}
                    className="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80 text-foreground border border-border/60 cursor-pointer"
                  >
                    ✨ Perfeita para
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertTemplate("🎀 Detalhes do produto:\n- ")}
                    className="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80 text-foreground border border-border/60 cursor-pointer"
                  >
                    🎀 Detalhes
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertTemplate("- Novo tópico")}
                    className="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80 text-foreground border border-border/60 cursor-pointer"
                  >
                    • Lista (-)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertTemplate("**Destaque em negrito**")}
                    className="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80 text-foreground border border-border/60 cursor-pointer font-bold"
                  >
                    **Negrito**
                  </button>
                </div>
                <p className="text-[10px] text-muted-foreground leading-tight">
                  Aceita formatação com quebras de linha, emojis (✨, 🎀, 📦), tópicos (-) e **negrito**.
                </p>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl border border-border bg-card/50 min-h-[120px] text-xs space-y-1">
                {form.description.trim() ? (
                  <FormattedDescription text={form.description} className="text-xs" />
                ) : (
                  <p className="text-muted-foreground italic text-center py-6">
                    Nenhuma descrição digitada ainda. Volte ao editor ou gere uma descrição com IA.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Prazo de Confecção & Selo de Destaque */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="sp-leadtime" className="text-xs font-semibold flex items-center gap-1">
                <Clock size={12} className="text-amber-600" />
                Prazo de Confecção (dias úteis)
              </Label>
              <Input
                id="sp-leadtime"
                type="number"
                min="1"
                placeholder="5"
                value={form.leadTimeDays}
                onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sp-badge" className="text-xs font-semibold flex items-center gap-1">
                <Tag size={12} className="text-primary" />
                Selo / Destaque (opcional)
              </Label>
              <Input
                id="sp-badge"
                placeholder="Ex: Mais Vendido, Lançamento"
                value={form.badge}
                onChange={(e) => setForm({ ...form, badge: e.target.value })}
              />
            </div>
          </div>

          {/* Opções de Personalização e Ativação na Vitrine */}
          <div className="p-3.5 rounded-xl bg-muted/40 border border-border/70 space-y-3">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor="sp-customizable" className="text-xs font-semibold cursor-pointer flex items-center gap-1.5">
                  <Sparkles size={13} className="text-catalog-accent-light dark:text-catalog-accent-dark" />
                  Permite Personalização com Nome ou Tema
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  O cliente poderá digitar o nome da criança ou tema desejado antes de enviar para o WhatsApp.
                </p>
              </div>
              <Switch
                id="sp-customizable"
                checked={form.isCustomizable}
                onCheckedChange={(checked) => setForm({ ...form, isCustomizable: checked })}
              />
            </div>

            
            <div className="pt-3 border-t border-border/60">
              <Label className="text-xs font-semibold mb-2 flex items-center gap-1.5">
                <Globe size={13} className="text-emerald-600" />
                Status na Vitrine
              </Label>
              <Select value={form.status} onValueChange={(val) => {
                if (val === 'active' || val === 'paused' || val === 'hidden') {
                  setForm({ ...form, status: val });
                }
              }}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Selecione o status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">
                    <span className="font-semibold text-emerald-600">🟢 Ativo (Vendas abertas)</span>
                  </SelectItem>
                  <SelectItem value="paused">
                    <span className="font-semibold text-amber-500">🟠 Pausado (Esgotado / Vitrine apenas)</span>
                  </SelectItem>
                  <SelectItem value="hidden">
                    <span className="font-semibold text-red-500">🔴 Oculto (Não aparece no catálogo)</span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

          </div>
          </fieldset>
        </DialogBody>

        <DialogFooter className="p-4 sm:p-6 pt-3 border-t border-border">
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={handleSave} disabled={saving || analyzingWithAi}>
            {saving && <Loader2 className="size-4 mr-2 animate-spin" />}
            {editing ? "Salvar Alterações" : "Publicar na Vitrine"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog
      open={Boolean(pendingAiPrompt)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleDeclineAiPrompt();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pendingAiPrompt?.reason === 'cover'
              ? 'Deseja reanalisar a nova capa com IA?'
              : (pendingAiPrompt?.addedCount ?? 1) > 1
                ? 'Deseja analisar as novas fotos com IA?'
                : 'Deseja analisar a nova foto com IA?'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pendingAiPrompt?.reason === 'cover'
              ? 'Como geralmente é o mesmo produto, você pode manter os dados atuais ou pedir para a IA preencher novamente a partir da nova capa.'
              : 'Como geralmente é o mesmo produto, você pode continuar preenchendo manualmente ou pedir para a IA analisar agora.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={handleDeclineAiPrompt}>
            Não, preencher manualmente
          </AlertDialogCancel>
          <AlertDialogAction onClick={handleConfirmAiPrompt}>
            Sim, analisar com IA
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

