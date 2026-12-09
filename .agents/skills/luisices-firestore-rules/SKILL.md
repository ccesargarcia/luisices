---
name: luisices-firestore-rules
description: >-
  Use this skill whenever reading, writing, optimizing, or debugging Firebase
  Firestore Security Rules (firestore.rules) in Luisices. Enforces strategies to
  prevent the 1,000 CEL expression limit, AST depth violations, and tests rules
  via integration suites.
---

# Luisices Firestore Security Rules Runbook

This skill outlines the strict rules, architectural constraints, and optimization patterns required when modifying `firestore.rules` in Luisices.

---

## ⚡ The 1,000 CEL Expression Limit

Firestore evaluates security rules using CEL. A request has a finite expression-evaluation budget (the documented ceiling is 1,000 evaluations); this is distinct from AST depth/size limits and document access-call limits. Do not describe this budget as “1,000 AST nodes.” A multi-document transaction can evaluate rules for each write, so review the complete operation rather than only one document's rule.

If a request exhausts the evaluation budget, the write is rejected. Client SDKs may surface a generic `PERMISSION_DENIED`; inspect emulator or server diagnostics before concluding that the user lacks a role. A 20-tag order is a regression scenario to test, not by itself proof that the budget is exhausted.

---

## 🛡️ Core Rules & Anti-Patterns

### 1. Tag & Array Validation: Batching with Delimiters (`\u0000`)
❌ **NEVER DO THIS (Blows the 1,000 limit):**
```cel
// Bad: 20 separate function calls and property accesses create hundreds of AST nodes
isValidTag(tags[0]) && isValidTag(tags[1]) && ... && isValidTag(tags[19])
```

✅ **Existing tested pattern for validating a full 20-tag list:**
Concatenate elements with a null byte delimiter (`\u0000`) and newline (`\n`), then validate with a single `matches()` regex call:
```cel
function are5TagsValid(t0, t1, t2, t3, t4) {
  return (t0.size() + t1.size() + t2.size() + t3.size() + t4.size()) == 10
    && (t0.name + '\u0000' + t0.color + '\n'
      + t1.name + '\u0000' + t1.color + '\n'
      + t2.name + '\u0000' + t2.color + '\n'
      + t3.name + '\u0000' + t3.color + '\n'
      + t4.name + '\u0000' + t4.color)
      .matches('^([^\\s\u0000\n]([^\u0000\n]{0,78}[^\\s\u0000\n])?\u0000#[a-fA-F0-9]{6}([a-fA-F0-9]{2})?\n){4}[^\\s\u0000\n]([^\u0000\n]{0,78}[^\\s\u0000\n])?\u0000#[a-fA-F0-9]{6}([a-fA-F0-9]{2})?$');
}

function are20TagsValid(tags) {
  return are5TagsValid(tags[0], tags[1], tags[2], tags[3], tags[4])
    && are5TagsValid(tags[5], tags[6], tags[7], tags[8], tags[9])
    && are5TagsValid(tags[10], tags[11], tags[12], tags[13], tags[14])
    && are5TagsValid(tags[15], tags[16], tags[17], tags[18], tags[19]);
}
```

---

### 2. Differential Checking on Updates
During `update` operations, do not re-validate complex arrays if they have not changed:
```cel
// If tags were not touched, skip expensive deep validation:
let tagsUnchanged = request.resource.data.tags == resource.data.tags;
return tagsUnchanged || isValidOrderTags(request.resource.data.tags);
```

---

### 3. Aggressive Short-Circuiting Order
Place the cheapest and most likely-to-fail conditions first:
```cel
// Good order:
// 1. Auth check (almost free)
// 2. Role check (custom claim or simple comparison)
// 3. Array size check (single integer comparison)
// 4. Expensive deep field / regex validation (last)
allow update: if request.auth != null
  && (isAdmin() || (isOwner() && request.resource.data.tags.size() <= 20 && isValidOrderTags(...)));
```

---

### 4. Limit `get()` and `exists()` Calls
- Firestore allows a maximum of **10 `get()`/`exists()` calls** across the entire rule evaluation.
- Cache results inside functions using `let`:
```cel
let userDoc = get(/databases/$(database)/documents/users/$(request.auth.uid));
return userDoc.data.role == 'admin' && userDoc.data.active == true;
```

---

### 5. RBAC Module Permission Parity (`firestore.rules` & `storage.rules`)
- **Never short-circuit owner permissions on `create`/`update`/`delete`**:
  - In `firestore.rules`, always pair ownership checks (`resource.data.userId == request.auth.uid`) with `userHasPerm(module, action)`.
  - In `storage.rules`, never write `request.auth.uid == userId || ...` on mutating rules (`create`, `update`, `delete`) without verifying `ownerHasPerm(userId, module, action)`.
- **Gallery Create, Edit vs Delete**:
  - Updating `/gallery/{itemId}` in `firestore.rules` uses `canUpdateGalleryItem`: soft-delete transitions touching `deletedAt` require `gallery.delete` (`userHasPerm('gallery', 'delete') || employeeHasGalleryPerm('delete')`), while ordinary metadata updates require `gallery.edit` (`userHasPerm('gallery', 'edit') || employeeHasGalleryPerm('edit')`).
  - In `storage.rules`, keep `allow create` and `allow update` separate for both order attachments and gallery images, and require `resource == null` for create and `resource != null` for update. Create requires `'create'`; update is for existing object metadata and requires `'edit'`. Replacing content requires delete plus a new upload.
  - Legacy non-employee profiles whose `gallery` map has no `edit` key retain their old edit behavior through `gallery.create`; a profile with `edit: false` explicitly is denied. Add tests for both cases and remove this compatibility fallback after profile migration.
- **Exact Cent Math on Quotes (`isValidQuoteMath`)**:
  - `isValidQuoteMath` requires `subtotalCents == sum(quantity * round(unitPrice * 100))` and `totalPriceCents == subtotalCents - discountValueCents + shippingValueCents`. Any backend/MCP quote generator (such as `createQuote` in `functions/ai/repositories.js`) must use `Math.ceil(totalPriceCents / quantity)` for `unitPriceCents` and put any remainder cents into `discount` (`discountType: 'fixed'`) so subsequent client edits pass `firestore.rules`.
- See also the `luisices-platform-security` skill for end-to-end platform security invariants and Red Team attack simulations.

---

## 🧪 6. Testing & Verification

Every change to `firestore.rules` or `storage.rules` **must** be validated against both the unit security suites and the Firestore Emulator integration suite before merging:

```bash
# Run unit security & attack simulation checks:
npx vitest run tests/unit/security-attack-simulations.test.ts tests/unit/security-audit-fixes-verification.test.ts

# Test order, gallery, and quote validations in the Firestore Emulator:
npm run test:integration
```

All tests must pass with 0 failures before deploying rules to Firebase.

### 7. Pedidos, ledger e agregados financeiros

- isOwner(userId) confirma identidade e sessão ativa; não equivale à permissão do módulo. Em regras de salesLedger e salesMonthlySummaries, confira separadamente leitura, edição e exclusão contra a permissão de pedidos ou relatórios escolhida para o produto. Não deixe um ramo amplo de proprietário ignorar o controle de ação.
- Os testes do Emulator de 2026-12-08 reproduziram que um proprietário sem orders.view/edit/delete podia ler salesLedger, alterar um campo descritivo e excluí-lo; também podia editar salesMonthlySummaries. Uma branch de remediação agora restringe essas ações; não assuma que a regra está publicada sem conferir o ambiente.
- customers.totalOrders e customers.totalSpent são agregados derivados. A branch moveu o decremento do soft delete para a transação server-side; os fluxos autoritativos de criação/edição também usam Functions/Admin SDK. O fallback de gravação do cliente em firebaseOrderService existe exclusivamente em MODE=test e falha nas Rules atuais fora desse modo. Antes de qualquer novo caminho cliente gravar agregados, mova-o para operação autoritativa, atômica e idempotente.
- Preserve orders/{id}/paymentEvents como append-only pelo cliente: leitura segue a autorização do pedido; escrita permanece exclusiva das operações server-side. Cubra dono, funcionário atribuído, usuário sem permissão e outro tenant.
- Após qualquer mudança, teste no Emulator: leitura, edição não financeira, adulteração financeira e exclusão do ledger; leitura e escrita de resumo mensal; tentativa de adulterar agregados do cliente; criação, edição, pagamento, permuta, backfill e soft delete normal/idempotente. Execute também testes unitários de segurança e typecheck. Verifique logs de limite de 1.000 expressões mesmo quando o teste de negação passa.

### 8. Anexos privados de pedidos no Storage

- Novos uploads de anexo/thumbnails devem usar `users/{order.userId}/orders/{orderId}/...`, nunca o UID do funcionário por padrão. Upload exige que o pedido já exista e que o `userId` do prefixo corresponda ao `orders/{orderId}.userId`.
- Autorize proprietário, administrador ou funcionário atribuído com a ação correspondente (`view`, `create`, `edit`, `delete`), sempre com base no pedido consultado. Não permita upload antes de criar/converter o pedido; `email_draft` é fluxo separado e mantém caminho e permissões próprios.
- Para imagens de pedidos vinculadas à coleção `gallery`, mantenha `gallery.userId == orders.userId` quando o objeto estiver em `users/{orders.userId}/orders/{orderId}/...`. A consulta da galeria para funcionários deve incluir apenas o próprio UID e o tenant indicado por `createdBy` (ou `invitedBy` se `createdBy` estiver ausente); Rules e endpoints de mídia devem aplicar a mesma relação, sem aceitar qualquer funcionário com `gallery.view`.
- Compatibilidade legada: arquivos já enviados em `users/{uploaderUid}/orders/{orderId}/...` podem continuar legíveis/editáveis/removíveis se a sessão tiver a permissão correspondente para aquele pedido. Não exija igualdade do prefixo antigo para essas operações; a regra ainda deve consultar e autorizar o pedido, evitando acesso por conhecer apenas um caminho Storage.
- Teste no Emulator proprietário e funcionário atribuído no prefixo do dono, prefixo de outro tenant, pedido inexistente, leitura de arquivo legado pelo dono e pelo funcionário atribuído, e negação a funcionário não atribuído. Confira logs para distinguir negação esperada de erro CEL.
- **Limite bearer:** `getDownloadURL()` cria URL com token; `toCdnUrl()` preserva a query e o Cloudflare CDN encaminha `token` ao Firebase Storage. Quem possui essa URL pode baixar fora da sessão Firebase, sem reavaliar Storage Rules. Testes de `getBytes()` provam autorização do SDK, não privacidade da URL. Antes de promover qualquer endurecimento de leitura, mapear URL persistida, componente de renderização, CDN, arquivos legados e estratégia de revogação/substituição; não afirmar confidencialidade enquanto tokens bearer continuarem ativos.
- **Migração de prefixos mantendo CDN:** `scripts/migrate-order-attachment-paths.mjs` oferece dry-run read-only por padrão, limitado remotamente a `luisices-dev` e ao Emulator sintético. O dry-run verifica existência de origem/destino e conflitos sem gravar. Apply exige `--apply --confirm-project=luisices-dev`; copia arquivo e thumbnail ao prefixo de `orders/{orderId}.userId`, reescreve `orders.attachments` e `gallery.imageUrl`, preserva origem e mantém token bearer. Leia a spec `specs/features/firestore-rules-reengineering/spec.md`, revise contagens antes de apply, e nunca trate a migração como revogação dos links antigos ou como leitura autenticada. Produção é recusada pelo script.
- **Auditoria independente da galeria:** execute `node scripts/migrate-order-attachment-paths.mjs --project=luisices-dev --audit-gallery`. A opção só lê `gallery` e o documento do pedido referenciado; classifica contagens agregadas sem imprimir IDs, caminhos ou tokens e rejeita `--apply`. Diferencie mídias fora do escopo (por exemplo, imagens `users/{uid}/gallery/...`) de links para `users/{uid}/orders/{orderId}/...`; só estes últimos são comparados ao `orders/{orderId}.userId`.
