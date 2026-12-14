import { describe, expect, it } from 'vitest';
import {
  buildMigratedOrderAttachmentUrl,
  auditGalleryOrderAttachmentLinks,
  parseGalleryOrderAttachmentReference,
  parseOrderAttachmentUrl,
  planOrderAttachmentPathMigration,
} from '../../scripts/migrate-order-attachment-paths.mjs';

describe('migração de anexos de pedidos para o prefixo do proprietário', () => {
  it('reconhece links de anexo da galeria no CDN Dev e paths crus', () => {
    expect(parseGalleryOrderAttachmentReference(
      'https://cdn-dev.luisices.com.br/users/employee/orders/order-1/foto.webp?token=secret',
    )).toMatchObject({ status: 'order-attachment', pathUserId: 'employee', pathOrderId: 'order-1' });
    expect(parseGalleryOrderAttachmentReference('users/owner/orders/order-2/foto.webp'))
      .toMatchObject({ status: 'order-attachment', pathUserId: 'owner', pathOrderId: 'order-2' });
    expect(parseGalleryOrderAttachmentReference(
      'https://cdn.luisices.com.br/users/employee/orders/order-1/foto.webp?token=secret',
    )).toMatchObject({ status: 'unsupported' });
  });

  it('audita referências da galeria sem imprimir links e compara com o pedido', async () => {
    const gallery = [
      { id: 'g1', data: () => ({ orderId: 'order-1', imageUrl: 'users/owner/orders/order-1/a.webp' }) },
      { id: 'g2', data: () => ({ orderId: 'order-1', imageUrl: 'users/employee/orders/order-1/b.webp' }) },
      { id: 'g3', data: () => ({ orderId: 'missing', imagePath: 'users/staff/orders/missing/c.webp' }) },
      { id: 'g4', data: () => ({ orderId: 'order-2', imageUrl: 'users/owner/orders/order-3/d.webp' }) },
      { id: 'g5', data: () => ({ imageUrl: 'users/owner/gallery/e.webp' }) },
      { id: 'g6', data: () => ({ imageUrl: 'users/owner/orders/email_draft/f.pdf' }) },
    ];
    const orders = {
      'order-1': { exists: true, data: () => ({ userId: 'owner' }) },
      missing: { exists: false, data: () => undefined },
    };
    const db = {
      collection(name: string) {
        if (name === 'gallery') return {
          orderBy() { return this; },
          limit() { return this; },
          async get() { return { docs: gallery, empty: false, size: gallery.length }; },
        };
        if (name === 'orders') return {
          doc(id: string) { return { get: async () => orders[id] || { exists: false, data: () => undefined } }; },
        };
        throw new Error(`Unexpected collection: ${name}`);
      },
    };
    const messages: string[] = [];
    const stats = await auditGalleryOrderAttachmentLinks({ db, logger: { log: (message: string) => messages.push(message) } });
    expect(stats).toMatchObject({
      galleryItemsScanned: 6,
      attachmentReferences: 4,
      alreadyOwnerPrefix: 1,
      legacyPrefixMismatch: 1,
      missingOrders: 1,
      mismatchedOrderIds: 1,
      unsupportedReferences: 1,
      unrelatedGalleryMedia: 1,
    });
    expect(messages.join('\n')).not.toContain('users/');
    expect(messages.join('\n')).not.toContain('secret');
  });

  it('lê URL CDN Dev e conserva origem/consulta ao trocar o prefixo e o token', () => {
    const url = 'https://cdn-dev.luisices.com.br/users/employee/orders/order-1/foto%20final.webp?alt=media&token=old-token';
    const parsed = parseOrderAttachmentUrl(url);
    expect(parsed).toMatchObject({
      objectPath: 'users/employee/orders/order-1/foto final.webp',
      pathUserId: 'employee',
      orderId: 'order-1',
      objectSuffix: 'foto final.webp',
    });

    expect(buildMigratedOrderAttachmentUrl(
      url,
      'users/owner/orders/order-1/foto final.webp',
      'new-token',
    )).toBe('https://cdn-dev.luisices.com.br/users/owner/orders/order-1/foto%20final.webp?alt=media&token=new-token');
  });

  it('reescreve URL Firebase Storage mantendo bucket e emitindo path codificado', () => {
    const url = 'https://firebasestorage.googleapis.com/v0/b/luisices-dev.firebasestorage.app/o/users%2Femployee%2Forders%2Forder-1%2Ffoto.webp?alt=media&token=old-token';
    expect(buildMigratedOrderAttachmentUrl(
      url,
      'users/owner/orders/order-1/foto.webp',
      'new-token',
    )).toBe('https://firebasestorage.googleapis.com/v0/b/luisices-dev.firebasestorage.app/o/users%2Fowner%2Forders%2Forder-1%2Ffoto.webp?alt=media&token=new-token');
  });

  it('planeja arquivo original e thumbnail, ignora prefixo já migrado, e-mail e pedido divergente', () => {
    const plan = planOrderAttachmentPathMigration('order-1', {
      userId: 'owner',
      attachments: [
        {
          url: 'https://cdn-dev.luisices.com.br/users/employee/orders/order-1/original.webp?token=a',
          thumbnail: 'https://cdn-dev.luisices.com.br/users/employee/orders/order-1/thumbnails/thumb.webp?token=b',
        },
        { url: 'https://cdn-dev.luisices.com.br/users/owner/orders/order-1/already.webp?token=c' },
        { url: 'https://cdn-dev.luisices.com.br/users/employee/orders/email_draft/mail.pdf?token=d' },
        { url: 'https://cdn-dev.luisices.com.br/users/employee/orders/other-order/foreign.webp?token=e' },
      ],
    });

    expect(plan.ownerUid).toBe('owner');
    expect(plan.diagnostics).toEqual({
      referencesScanned: 5,
      recognizedReferences: 4,
      alreadyOwnerPrefix: 1,
      unsupportedReferences: 1,
      mismatchedOrderReferences: 1,
    });
    expect(plan.objects.map(({ sourcePath, destinationPath }) => [sourcePath, destinationPath])).toEqual([
      ['users/employee/orders/order-1/original.webp', 'users/owner/orders/order-1/original.webp'],
      ['users/employee/orders/order-1/thumbnails/thumb.webp', 'users/owner/orders/order-1/thumbnails/thumb.webp'],
    ]);
  });

  it.each([
    'https://cdn.luisices.com.br/users/employee/orders/order-1/private.webp?token=prod',
    'https://cdn-dev.luisices.com.br/users/employee/orders/order-1/../private.webp?token=x',
    'https://example.com/users/employee/orders/order-1/private.webp?token=x',
    'not a URL',
  ])('não aceita URL fora do conjunto de migração Dev: %s', (url) => {
    expect(parseOrderAttachmentUrl(url)).toBeNull();
  });
});
