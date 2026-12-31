// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const randomMocks = vi.hoisted(() => ({ counter: 0 }));

vi.mock('../../src/contexts/AuthContext', () => ({
  useAuth: () => ({ userProfile: { role: 'admin', permissions: {} } }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock('../../src/app/components/ui/dialog', () => ({
  Dialog: ({ children }: any) => <div>{children}</div>,
  DialogContent: ({ children }: any) => <section>{children}</section>,
  DialogHeader: ({ children }: any) => <header>{children}</header>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogBody: ({ children }: any) => <main>{children}</main>,
  DialogFooter: ({ children }: any) => <footer>{children}</footer>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
}));
vi.mock('../../src/app/components/ui/button', () => ({
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
}));
vi.mock('../../src/app/components/ui/input', () => ({ Input: (props: any) => <input {...props} /> }));
vi.mock('../../src/app/components/ui/label', () => ({ Label: (props: any) => <label {...props} /> }));
vi.mock('../../src/app/components/ui/textarea', () => ({ Textarea: (props: any) => <textarea {...props} /> }));
vi.mock('../../src/app/components/ui/switch', () => ({
  Switch: ({ checked, onCheckedChange, ...props }: any) => (
    <input type="checkbox" checked={checked} onChange={(event) => onCheckedChange(event.target.checked)} {...props} />
  ),
}));
vi.mock('../../src/app/components/ui/select', () => ({
  Select: ({ children }: any) => <div>{children}</div>,
  SelectContent: ({ children }: any) => <div>{children}</div>,
  SelectItem: ({ children }: any) => <div>{children}</div>,
  SelectTrigger: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  SelectValue: ({ placeholder }: any) => <span>{placeholder}</span>,
}));
vi.mock('../../src/services/firebaseStoreProductService', () => ({
  firebaseStoreProductService: {
    createStoreProduct: vi.fn(), updateStoreProduct: vi.fn(),
    getStoreProductDraft: vi.fn(), getStoreProduct: vi.fn(),
    stageStoreProductGalleryPhoto: vi.fn(), commitStoreProductGallery: vi.fn(),
    enrichStoreProductWithAi: vi.fn().mockResolvedValue({}),
  },
}));
vi.mock('../../src/app/components/FormattedDescription', () => ({ FormattedDescription: () => <div /> }));
vi.mock('../../src/app/utils/imageOptimizer', () => ({ optimizeImageForAi: vi.fn() }));
vi.mock('../../src/app/utils/random', () => ({ secureRandomId: () => `draft-product-test-${++randomMocks.counter}` }));

import { StoreProductDialog } from '../../src/app/components/store/StoreProductDialog';
import { firebaseStoreProductService } from '../../src/services/firebaseStoreProductService';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
});

describe('rascunho do produto aberto', () => {
  it('preserva campos editados quando o snapshot do mesmo produto e as categorias mudam', async () => {
    const product = {
      id: 'product-1',
      name: 'Nome original',
      price: 12,
      category: 'Cadernos',
      description: 'Descrição original',
      leadTimeDays: 5,
      active: true,
    } as any;
    const render = (editing: any, existingCategories: string[]) => act(() => root!.render(
      <StoreProductDialog open onOpenChange={vi.fn()} editing={editing} existingCategories={existingCategories} />,
    ));

    await render(product, ['Cadernos']);
    const nameInput = container!.querySelector<HTMLInputElement>('#sp-name')!;
    const descriptionInput = container!.querySelector<HTMLTextAreaElement>('#sp-desc')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'Rascunho em andamento');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(descriptionInput, 'Texto que ainda não salvei');
      descriptionInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await render({ ...product, name: 'Nome atualizado pelo snapshot', description: 'Snapshot novo' }, ['Cadernos', 'Novidades']);

    expect(container!.querySelector<HTMLInputElement>('#sp-name')?.value).toBe('Rascunho em andamento');
    expect(container!.querySelector<HTMLTextAreaElement>('#sp-desc')?.value).toBe('Texto que ainda não salvei');
  });

  it('envia a ordem final em um único commit e mantém a capa escolhida', async () => {
    const product = {
      id: 'product-gallery', name: 'Caderno', price: 12, category: 'Papelaria', description: 'Feito à mão',
      leadTimeDays: 5, active: true, galleryRevision: 7,
      images: [
        { id: 'cover', url: 'https://cdn.example/cover.webp', storagePath: null },
        { id: 'detail', url: 'https://cdn.example/detail.webp', storagePath: null },
      ],
    } as any;
    vi.mocked(firebaseStoreProductService.stageStoreProductGalleryPhoto).mockResolvedValue({
      id: 'new-asset', url: 'https://cdn.example/new.webp', storagePath: 'store/products/new.webp',
    });
    vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mockResolvedValue({
      success: true, productId: product.id, galleryRevision: 8, catalogVersion: 10,
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:new-photo'),
      revokeObjectURL: vi.fn(),
    });
    await act(async () => root!.render(<StoreProductDialog open onOpenChange={vi.fn()} editing={product} existingCategories={['Papelaria']} />));
    await act(async () => container!.querySelector<HTMLInputElement>('#auto-ai-photo')!.click());

    const file = new File(['photo'], 'new.webp', { type: 'image/webp' });
    const input = container!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => container!.querySelector<HTMLButtonElement>('[aria-label="Mover foto 3 para antes"]')!.click());
    await act(async () => root!.render(
      <StoreProductDialog
        open
        onOpenChange={vi.fn()}
        editing={{ ...product, name: 'Nome atualizado em outra sessão' }}
        existingCategories={['Papelaria']}
      />,
    ));
    const saveButton = Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Salvar Alterações'))!;
    await act(async () => saveButton.click());

    expect(firebaseStoreProductService.updateStoreProduct).not.toHaveBeenCalled();
    expect(firebaseStoreProductService.stageStoreProductGalleryPhoto).toHaveBeenCalledOnce();
    expect(firebaseStoreProductService.commitStoreProductGallery).toHaveBeenCalledOnce();
    const [, revision, images, , updates] = vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[0];
    expect(revision).toBe(7);
    expect(images.map((image) => image.id)).toEqual(['cover', 'new-asset', 'detail']);
    expect(updates).not.toHaveProperty('name');
  });

  it('mantém a chave no retry idêntico e troca a chave quando o rascunho muda após falha', async () => {
    const product = {
      id: 'product-retry', name: 'Caderno', price: 12, category: 'Papelaria', description: '',
      leadTimeDays: 5, active: true, galleryRevision: 2,
      images: [{ id: 'cover', url: 'https://cdn.example/cover.webp', storagePath: null }],
    } as any;
    vi.mocked(firebaseStoreProductService.stageStoreProductGalleryPhoto).mockImplementation(async (_id, file) => ({
      id: file.name.replace('.webp', ''), url: `https://cdn.example/${file.name}`, storagePath: `store/products/${file.name}`,
    }));
    vi.mocked(firebaseStoreProductService.commitStoreProductGallery)
      .mockRejectedValueOnce(Object.assign(new Error('resposta perdida'), { code: 'unavailable' }))
      .mockRejectedValueOnce(Object.assign(new Error('resposta perdida'), { code: 'unavailable' }))
      .mockResolvedValue({ success: true, productId: product.id, galleryRevision: 3, catalogVersion: 11 });
    vi.mocked(firebaseStoreProductService.getStoreProduct).mockResolvedValue({
      ...product,
      galleryRevision: 3,
      images: [product.images[0], { id: 'one', url: 'https://cdn.example/one.webp', storagePath: 'store/products/one.webp' }],
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
      revokeObjectURL: vi.fn(),
    });
    await act(async () => root!.render(<StoreProductDialog open onOpenChange={vi.fn()} editing={product} existingCategories={['Papelaria']} />));
    await act(async () => container!.querySelector<HTMLInputElement>('#auto-ai-photo')!.click());
    const input = container!.querySelector<HTMLInputElement>('input[type="file"]')!;
    const saveButton = () => Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Salvar Alterações'))!;

    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['one'], 'one.webp', { type: 'image/webp' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => saveButton().click());
    await act(async () => saveButton().click());
    expect(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[0][3])
      .toBe(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[1][3]);

    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['two'], 'two.webp', { type: 'image/webp' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => saveButton().click());
    expect(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[2][3])
      .not.toBe(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[1][3]);
    expect(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[2][1]).toBe(3);
  });

  it('recupera produto novo após falha de upload e salva o campo alterado com a galeria', async () => {
    const created = {
      id: 'draft-product-new', name: 'Caderno', price: 12, category: 'Papelaria', description: '',
      leadTimeDays: 5, badge: undefined, isCustomizable: true, active: true, status: 'active',
      images: [], galleryRevision: 0,
    } as any;
    vi.mocked(firebaseStoreProductService.createStoreProduct).mockImplementation(async (_data, id) => ({ ...created, id: id! }));
    vi.mocked(firebaseStoreProductService.getStoreProductDraft).mockImplementation(async (id) => ({ ...created, id }));
    vi.mocked(firebaseStoreProductService.stageStoreProductGalleryPhoto)
      .mockRejectedValueOnce(new Error('falha temporária no upload'))
      .mockResolvedValue({ id: 'photo', url: 'https://cdn.example/photo.webp', storagePath: 'store/products/photo.webp' });
    vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mockResolvedValue({
      success: true, productId: created.id, galleryRevision: 1, catalogVersion: 2,
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:new-photo'),
      revokeObjectURL: vi.fn(),
    });
    await act(async () => root!.render(<StoreProductDialog open onOpenChange={vi.fn()} existingCategories={['Papelaria']} />));
    await act(async () => container!.querySelector<HTMLInputElement>('#auto-ai-photo')!.click());
    const nameInput = container!.querySelector<HTMLInputElement>('#sp-name')!;
    const priceInput = container!.querySelector<HTMLInputElement>('#sp-price')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'Caderno com capa nova');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(priceInput, '12,00');
      priceInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const fileInput = container!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [new File(['photo'], 'photo.webp', { type: 'image/webp' })] });
    await act(async () => fileInput.dispatchEvent(new Event('change', { bubbles: true })));
    const saveButton = () => Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Publicar na Vitrine'))!;
    await act(async () => saveButton().click());
    await act(async () => saveButton().click());

    const stableDraftId = vi.mocked(firebaseStoreProductService.createStoreProduct).mock.calls[0][1];
    expect(firebaseStoreProductService.getStoreProductDraft).toHaveBeenCalledWith(stableDraftId);
    const updates = vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[0][4];
    expect(updates).toMatchObject({ name: 'Caderno com capa nova' });
    expect(firebaseStoreProductService.createStoreProduct).toHaveBeenCalledOnce();
  });

  it('repete exatamente o payload de commit após perder a resposta de um produto novo', async () => {
    const draft = {
      id: 'draft-product-retry', name: 'Caderno refeito', price: 12, category: 'Papelaria', description: '',
      leadTimeDays: 5, badge: undefined, isCustomizable: true, active: true, status: 'active',
      images: [], galleryRevision: 0,
    } as any;
    const committed = {
      ...draft,
      images: [{ id: 'uploaded', url: 'https://cdn.example/uploaded.webp', storagePath: 'store/products/uploaded.webp' }],
      galleryRevision: 1,
    };
    vi.mocked(firebaseStoreProductService.createStoreProduct).mockResolvedValue(draft);
    vi.mocked(firebaseStoreProductService.getStoreProductDraft).mockResolvedValue(committed);
    vi.mocked(firebaseStoreProductService.stageStoreProductGalleryPhoto).mockResolvedValue(committed.images[0]);
    vi.mocked(firebaseStoreProductService.commitStoreProductGallery)
      .mockRejectedValueOnce(new Error('resposta perdida'))
      .mockResolvedValueOnce({ success: true, productId: draft.id, galleryRevision: 1, catalogVersion: 2 });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:retry-photo'),
      revokeObjectURL: vi.fn(),
    });
    await act(async () => root!.render(<StoreProductDialog open onOpenChange={vi.fn()} existingCategories={['Papelaria']} />));
    await act(async () => container!.querySelector<HTMLInputElement>('#auto-ai-photo')!.click());
    const nameInput = container!.querySelector<HTMLInputElement>('#sp-name')!;
    const priceInput = container!.querySelector<HTMLInputElement>('#sp-price')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'Caderno refeito');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(priceInput, '12,00');
      priceInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const input = container!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['photo'], 'photo.webp', { type: 'image/webp' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    const saveButton = () => Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Publicar na Vitrine'))!;
    await act(async () => saveButton().click());
    await act(async () => saveButton().click());

    const calls = vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(firebaseStoreProductService.stageStoreProductGalleryPhoto).toHaveBeenCalledOnce();
  });

  it('preserva o rascunho em conflito externo e permite confirmar a substituição contra a revisão atual', async () => {
    const product = {
      id: 'product-conflict', name: 'Caderno', price: 12, category: 'Papelaria', description: '',
      leadTimeDays: 5, active: true, galleryRevision: 2,
      images: [{ id: 'cover', url: 'https://cdn.example/cover.webp', storagePath: null }],
    } as any;
    vi.mocked(firebaseStoreProductService.stageStoreProductGalleryPhoto).mockResolvedValue({
      id: 'local-photo', url: 'https://cdn.example/local.webp', storagePath: 'store/products/local.webp',
    });
    vi.mocked(firebaseStoreProductService.commitStoreProductGallery)
      .mockRejectedValueOnce(Object.assign(new Error('revisão antiga'), { code: 'aborted' }))
      .mockResolvedValue({ success: true, productId: product.id, galleryRevision: 4, catalogVersion: 12 });
    vi.mocked(firebaseStoreProductService.getStoreProduct).mockResolvedValue({
      ...product, galleryRevision: 3,
      images: [{ id: 'remote-photo', url: 'https://cdn.example/remote.webp', storagePath: null }],
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:local-photo'),
      revokeObjectURL: vi.fn(),
    });
    await act(async () => root!.render(<StoreProductDialog open onOpenChange={vi.fn()} editing={product} existingCategories={['Papelaria']} />));
    await act(async () => container!.querySelector<HTMLInputElement>('#auto-ai-photo')!.click());
    const input = container!.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['local'], 'local.webp', { type: 'image/webp' })] });
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    const saveButton = () => Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Salvar Alterações'))!;
    await act(async () => saveButton().click());
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain('Seu rascunho continua aqui');
    await act(async () => Array.from(container!.querySelectorAll('button')).find((button) => button.textContent?.includes('Manter meu rascunho'))!.click());
    await act(async () => saveButton().click());

    expect(firebaseStoreProductService.getStoreProduct).toHaveBeenCalledWith(product.id);
    expect(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[1][1]).toBe(3);
    expect(vi.mocked(firebaseStoreProductService.commitStoreProductGallery).mock.calls[1][2].map((image) => image.id)).toEqual(['cover', 'local-photo']);
  });
});
