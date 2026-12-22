import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  OrderEditForm,
  type OrderEditState,
  type ProductItem,
} from '../../src/app/components/orders/OrderEditForm';

/**
 * Regressão do relato do Caio (2026-12-21 12:51, print real no dev, celular):
 * no formulário de edição do pedido aberto na gaveta, a renderização seguia
 * "péssima" mesmo depois da correção da rolagem (#392):
 * - o rótulo "Nome do Cliente *" aparecia SEM a caixa de entrada embaixo;
 * - nas linhas de produto, campos sumiam de forma alternada (Qtd da linha 1,
 *   nome e valor da linha 2, todos os campos da linha 3);
 * - o título da gaveta ("Editar Pedido") não aparecia e o topo tinha um vão.
 *
 * Investigação com renderização real (Playwright + Chromium, viewport mobile
 * 360/390px, composição idêntica à do OrderDetailsDialog em modo de edição):
 * - O DOM e a geometria sempre estiveram corretos: todos os campos existem
 *   com caixa própria (nome 358×40 em 390px; colunas dos itens alinhadas em
 *   x=60/170/234), opacidade 1, sem oclusão e sem overflow horizontal
 *   (scrollWidth == clientWidth em 360px e 390px). O título existe com caixa
 *   de 24px e o "vão" do topo corresponde à alça + cabeçalho + paddings.
 * - Os únicos elementos que somem no print são os `<input>` — e eram os únicos
 *   elementos do formulário com `backdrop-filter` (`backdrop-blur-md` nas
 *   duas variantes do componente `Input`). Com o blur ligado, o Chromium de
 *   teste rasteriza TODOS os campos habilitados como blocos sólidos de cor
 *   errada; no Chrome Android do Caio, as regiões dos campos não pintam.
 *   Sem `backdrop-filter`, os mesmos campos renderizam normalmente.
 *   `backdrop-filter` por campo dentro da gaveta do vaul (transform +
 *   rolagem) é o gatilho; rótulos, botões, checkbox e selects — sem blur —
 *   sempre pintaram, no print dele e na reprodução.
 *
 * Correção:
 * - `ui/input.tsx`: as duas variantes perdem o `backdrop-blur-md`. O fundo
 *   translúcido sobre as superfícies sólidas do app mantém a aparência.
 * - `NewOrderItemsSelect`: a grade de itens perde o `min-w-[320px]` fixo e
 *   vira fluida (`w-full`), para caber inteira em 360–430px sem depender de
 *   rolagem horizontal nem cortar a última coluna em contêineres estreitos.
 *
 * Varredura completa do mesmo gatilho (2026-12-21, logo após o #394):
 * - `.luisices-glass-input` (theme.css) ainda tinha `backdrop-filter:
 *   blur(12px)` e vai direto em campos: McpSettingsSection (2 SelectTrigger
 *   + 1 Input em diálogo com DialogBody rolável), OAuthIntegrationsSection
 *   (2 Input) e o rodapé de whatsapp/ChatInput (contêiner do campo de
 *   mensagem). Perde o blur, mantendo background/border.
 * - Dois contêineres COM campos dentro do modal do pedido (gaveta vaul no
 *   mobile) tinham `backdrop-blur-md`: a seção de Avisos
 *   (OrderWhatsAppNoticesSection) e o bloco "Responsável pela execução"
 *   (OrderDetailsDialog). Perdem o blur, mantendo bg-card/70/borda/sombra.
 * - A grade da permuta (OrderEditForm) tinha `min-w-[280px]` dentro de
 *   `overflow-x-auto` — mesma fragilidade da grade de itens: vira fluida
 *   (`w-full`, sem o wrapper de rolagem lateral morto), grade
 *   [1fr_48px_84px_32px] intacta.
 * - O rodapé do Copiloto (AiCopilotSheet) é o mesmo padrão: contêiner com
 *   `backdrop-blur-xs` envolvendo o `Textarea` de mensagem dentro de Sheet
 *   (transform). Perde o blur, mantendo bg-card/70/borda/paddings/safe-area.
 *   No mesmo arquivo, header (só botões), card da galeria e badges sobre
 *   foto não têm campo e mantêm o blur decorativo.
 * Fora de escopo de propósito: glass decorativo/de navegação/cards/catálogo,
 * casca de Dialog/Sheet, Tabs e tokens --popover/--card.
 *
 * Estes testes travam a estrutura: nenhum campo renderizado pelo formulário
 * pode carregar `backdrop-blur`, a fonte do `Input` não pode reintroduzi-lo,
 * as grades não podem voltar a ter largura mínima fixa, o bloco
 * `.luisices-glass-input` não pode voltar a ter `backdrop-filter`, os dois
 * contêineres do modal não podem voltar a ter `backdrop-blur-md`, o rodapé
 * do Copiloto não pode voltar a ter `backdrop-blur-xs`, e a massa
 * do print (3 itens: nomeado com valor, só com qtd/valor, brinde) renderiza
 * completa.
 */

const inputSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/ui/input.tsx'),
  'utf8',
);
const itemsSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/orders/NewOrderItemsSelect.tsx'),
  'utf8',
);
const themeSource = readFileSync(
  resolve(process.cwd(), 'src/styles/theme.css'),
  'utf8',
);
const noticesSource = readFileSync(
  resolve(
    process.cwd(),
    'src/app/components/orders/OrderWhatsAppNoticesSection.tsx',
  ),
  'utf8',
);
const detailsSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/OrderDetailsDialog.tsx'),
  'utf8',
);
const editFormSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/orders/OrderEditForm.tsx'),
  'utf8',
);
const copilotSource = readFileSync(
  resolve(process.cwd(), 'src/app/components/AiCopilotSheet.tsx'),
  'utf8',
);

const baseEditData: OrderEditState = {
  customerName: 'Cliente Teste',
  customerPhone: '11975526312',
  deliveryDate: '2026-12-19',
  notes: '',
  status: 'pending',
  paymentStatus: 'pending',
  paymentMethod: undefined,
  paidAmount: '',
  isExchange: false,
  exchangeNotes: '',
  cardColor: '',
};

const formatCurrency = (v: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);

/** Massa do print do Caio: item nomeado com valor, item com qtd/valor, brinde. */
const printProducts: ProductItem[] = [
  { name: 'Vaca', quantity: '1', unitPrice: '10,00' },
  { name: '', quantity: '1', unitPrice: '5,00' },
  { name: '', quantity: '1', unitPrice: '0,00', isGift: true },
];

function renderPrintForm() {
  return renderToStaticMarkup(
    <OrderEditForm
      editData={baseEditData}
      onEditDataChange={vi.fn()}
      editProducts={printProducts}
      onEditProductsChange={vi.fn()}
      editExchangeItems={[{ name: '', quantity: '1', unitPrice: '' }]}
      onEditExchangeItemsChange={vi.fn()}
      editTags={[]}
      onEditTagsChange={vi.fn()}
      totalPrice={15}
      originalPrice={15}
      formatCurrency={formatCurrency}
      onCancel={vi.fn()}
      onSave={vi.fn(async () => {})}
      isSaving={false}
      catalogProducts={[]}
    />,
  );
}

describe('fonte — gatilhos de pintura do formulário de pedido no mobile', () => {
  it('o componente Input não usa backdrop-blur em nenhuma variante', () => {
    expect(inputSource).not.toContain('backdrop-blur');
  });

  it('a grade de itens do pedido não impõe largura mínima fixa', () => {
    expect(itemsSource).not.toContain('min-w-[320px]');
  });

  it('o bloco .luisices-glass-input do theme.css não usa backdrop-filter', () => {
    // Só o bloco da classe: o comentário acima dele cita backdrop-filter
    // de propósito e não pode gerar falso positivo.
    const block = themeSource.match(/\.luisices-glass-input \{([^}]*)\}/);
    expect(block, 'bloco .luisices-glass-input não encontrado').not.toBeNull();
    expect(block![1]).not.toContain('backdrop-filter');
    expect(block![1]).toContain('background: var(--input)');
    expect(block![1]).toContain('border: 1px solid var(--border)');
  });

  it('a seção de Avisos do modal não usa backdrop-blur-md no contêiner', () => {
    const container = noticesSource.match(
      /<section aria-label="Avisos de WhatsApp do pedido" className="([^"]*)"/,
    );
    expect(container, 'contêiner da seção de Avisos não encontrado').not.toBeNull();
    expect(container![1]).not.toContain('backdrop-blur');
    expect(container![1]).toContain('bg-card/70');
  });

  it('o bloco Responsável pela execução do modal não usa backdrop-blur-md', () => {
    const container = detailsSource.match(
      /<div className="([^"]*)">\s*<label[^>]*>Responsável pela execução<\/label>/,
    );
    expect(container, 'contêiner do Responsável não encontrado').not.toBeNull();
    expect(container![1]).not.toContain('backdrop-blur');
    expect(container![1]).toContain('bg-card/70');
  });

  it('o rodapé do Copiloto (contêiner do Textarea) não usa backdrop-blur-xs', () => {
    // Ancorado no comentário do rodapé + className do contêiner: só a
    // classe é inspecionada, então menção em comentário não gera falso
    // positivo, e os blurs decorativos do arquivo (header sem campo,
    // galeria, badges) não entram na trava.
    const container = copilotSource.match(
      /\{\/\* Input Footer \*\/\}\s*<div className="([^"]*)"/,
    );
    expect(container, 'rodapé do Copiloto não encontrado').not.toBeNull();
    expect(container![1]).not.toContain('backdrop-blur');
    expect(container![1]).toContain('bg-card/70');
    expect(container![1]).toContain('border-t');
    expect(container![1]).toContain('pb-[max(0.75rem,env(safe-area-inset-bottom))]');
  });

  it('a grade da permuta não impõe largura mínima fixa e segue íntegra', () => {
    expect(editFormSource).not.toContain('min-w-[280px]');
    // Cabeçalho + linhas da permuta na mesma grade de colunas.
    expect(
      editFormSource.split('grid-cols-[1fr_48px_84px_32px]').length - 1,
    ).toBe(2);
  });
});

describe('renderização do formulário com a massa do print (3 itens)', () => {
  const html = renderPrintForm();

  it('renderiza nome e telefone do cliente com valores', () => {
    expect(html).toContain('id="customerName"');
    expect(html).toContain('value="Cliente Teste"');
    expect(html).toContain('id="customerPhone"');
    expect(html).toContain('value="11975526312"');
  });

  it('renderiza as 3 linhas de produto completas (nome, qtd e valor por linha)', () => {
    expect(html).toContain('value="Vaca"');
    expect(html).toContain('value="10,00"');
    expect(html).toContain('value="5,00"');
    // 3 campos de quantidade (um por linha), todos com valor 1
    expect(html.split('type="number"').length - 1).toBe(3);
    // Brinde marcado e valor do brinde desabilitado em 0,00
    expect(html).toContain('Sem valor monetário');
  });

  it('nenhum campo renderizado carrega backdrop-blur (gatilho da falha de pintura)', () => {
    expect(html).not.toContain('backdrop-blur');
  });
});
