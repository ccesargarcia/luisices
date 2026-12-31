/**
 * Gerador Dinâmico da Especificação OpenAPI 3.0.3 para Plugins ChatGPT.
 */

const { TOOL_SCOPE_MAP, MCP_SCOPES, getAcceptedToolScopes } = require('./constants');

const MONEY_TEXT_PATTERN = '^(?:R\\$\\s*)?(?:\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:[,.]\\d{1,2})?|[,.]\\d{1,2})$';

function moneyInput(description, { minimum = 0, maximum, exclusiveMinimum } = {}) {
  const numeric = { type: 'number' };
  if (minimum !== undefined) numeric.minimum = minimum;
  if (maximum !== undefined) numeric.maximum = maximum;
  if (exclusiveMinimum !== undefined) numeric.exclusiveMinimum = exclusiveMinimum;
  const string = { type: 'string', pattern: MONEY_TEXT_PATTERN };
  return {
    anyOf: [numeric, string],
    'x-accept-localized-money': true,
    ...(minimum !== undefined ? { minimum } : {}),
    ...(maximum !== undefined ? { maximum } : {}),
    ...(exclusiveMinimum !== undefined ? { exclusiveMinimum } : {}),
    description: `${description} Aceita número ou valor digitado como 25,50, 25.50 ou 1.234,56.`,
  };
}

/**
 * Definição padronizada de cada ferramenta com schemas de entrada e saída.
 */
const TOOLS_METADATA = [
  {
    name: 'query_orders_view',
    scope: 'orders:read',
    summary: 'Consultar Fila de Pedidos & Produção',
    description: 'Consulta pedidos por status (em_producao, pendente, concluido, entregue), status de pagamento, termo de busca ou data de entrega.',
    requestBody: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'todos', 'pendente', 'em_producao', 'concluido', 'entregue', 'atrasado'],
          description: 'Filtro por status do pedido. Padrão: todos.',
        },
        paymentStatus: {
          type: 'string',
          enum: ['all', 'paid', 'pending', 'partial', 'unpaid'],
          default: 'all',
          description: 'Filtro opcional por status de pagamento (requer payments:read ou financial:read quando diferente de "all"). "unpaid" retorna pedidos com pagamento pendente ou parcial (incluindo pedidos concluídos). Padrão: "all".',
        },
        searchTerm: {
          type: 'string',
          maxLength: 200,
          description: 'Busca por nome do cliente, número do pedido ou resumo do produto.',
        },
        startDate: {
          type: 'string',
          maxLength: 10,
          description: 'Data inicial no formato AAAA-MM-DD.',
        },
        endDate: {
          type: 'string',
          maxLength: 10,
          description: 'Data final no formato AAAA-MM-DD.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Quantidade máxima de pedidos retornados (máximo 50). Padrão: 15.',
          default: 15,
        },
      },
    },
  },
  {
    name: 'daily_briefing',
    scope: 'orders:read',
    summary: 'Raio-X Operacional do Dia',
    description: 'Retorna entregas previstas para hoje, pedidos em atraso, contagem em produção e pagamentos pendentes.',
    requestBody: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          maxLength: 10,
          description: 'Data de referência (AAAA-MM-DD). Se omitida, utiliza a data de hoje.',
        },
      },
    },
  },
  {
    name: 'query_customers',
    scope: 'customers:read',
    summary: 'Consultar Clientes & Contatos',
    description: 'Pesquisa clientes por nome, telefone WhatsApp ou cidade. Para localizar clientes atendidos por um colaborador, informe userIdentifier.',
    requestBody: {
      type: 'object',
      properties: {
        searchTerm: {
          type: 'string',
          maxLength: 200,
          description: 'Nome, número de telefone ou cidade do cliente.',
        },
        userIdentifier: { type: 'string', maxLength: 200, description: 'Identificador de colaborador, disponível apenas conforme as permissões do usuário.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Limite de clientes a retornar (máximo 50).',
          default: 10,
        },
      },
    },
  },
  {
    name: 'get_customer_history',
    scope: 'customers:read',
    summary: 'Consultar Histórico do Cliente',
    description: 'Retorna dados básicos e pedidos autorizados associados a um cliente. Valores e pagamentos só aparecem se a sessão também possuir pagamentos:read.',
    requestBody: {
      type: 'object',
      required: ['customerId'],
      properties: {
        customerId: { type: 'string', minLength: 1, maxLength: 128, description: 'ID do cliente obtido em query_customers.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 10, description: 'Máximo de pedidos recentes a retornar.' },
      },
    },
  },
  {
    name: 'query_delivery_schedule',
    scope: 'orders:read',
    summary: 'Consultar Agenda de Entregas',
    description: 'Lista entregas em um intervalo de até 31 dias, respeitando o acesso do usuário aos pedidos.',
    requestBody: {
      type: 'object',
      required: ['startDate', 'endDate'],
      properties: {
        startDate: { type: 'string', minLength: 10, maxLength: 10, description: 'Data inicial inclusiva (AAAA-MM-DD).' },
        endDate: { type: 'string', minLength: 10, maxLength: 10, description: 'Data final inclusiva (AAAA-MM-DD), até 31 dias após o início.' },
        status: { type: 'string', enum: ['all', 'pending', 'in-progress', 'completed', 'cancelled'], default: 'all' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
  {
    name: 'get_financial_summary',
    scope: 'financial:read',
    summary: 'Resumo Financeiro & Faturamento',
    description: 'Retorna métricas de faturamento realizado, total recebido, valores pendentes e ticket médio no período.',
    requestBody: {
      type: 'object',
      properties: {
        period: {
          type: 'string',
          description: 'Período desejado: "hoje", "esta_semana", "mes" (padrão), "mes_anterior", "ano", ou mês específico como "setembro".',
          default: 'mes',
        },
        userIdentifier: {
          type: 'string',
          maxLength: 200,
          description: 'Filtrar por colaborador específico (apenas administradores).',
        },
      },
    },
  },
  {
    name: 'calculate_pricing_estimate',
    scope: 'pricing:estimate',
    summary: 'Calculadora de Precificação & Custos',
    description: 'Calcula estimativa usando os campos por unidade do motor. Para compatibilidade, materialsCost (materiais totais do lote), laborHours (horas totais do lote) e targetMarginPercent são aceitos e convertidos explicitamente.',
    requestBody: {
      type: 'object',
      required: ['productName', 'quantity'],
      properties: {
        productName: {
          type: 'string',
          description: 'Nome ou tipo do produto (ex: "Caixa Cartonada 15x15", "Convite Luxo").',
        },
        quantity: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
          description: 'Quantidade de peças desejadas.',
        },
        unitCostRaw: { type: 'number', minimum: 0, maximum: 10000000, description: 'Custo de matéria-prima por unidade (alias legado).' },
        rawMaterialsCost: { type: 'number', minimum: 0, maximum: 10000000, description: 'Custo de matéria-prima por unidade.' },
        materialsCost: {
          type: 'number',
          minimum: 0,
          maximum: 10000000,
          description: 'Custo total do lote; convertido em custo unitário dividindo por quantity.',
        },
        customizationCost: { type: 'number', minimum: 0, maximum: 10000000, description: 'Custo de personalização por unidade.' },
        laborTimeMinutes: { type: 'number', minimum: 0, maximum: 60000, description: 'Tempo de mão de obra por unidade, em minutos.' },
        laborHours: {
          type: 'number',
          minimum: 0,
          maximum: 1000,
          description: 'Horas totais de mão de obra do lote; convertidas para minutos por unidade dividindo por quantity.',
        },
        setupTimeMinutes: { type: 'number', minimum: 0, maximum: 600000, description: 'Tempo de preparação do lote, em minutos.' },
        profitMarginPercent: { type: 'number', minimum: 0, maximum: 95, description: 'Margem de lucro em porcentagem.' },
        targetMarginPercent: {
          type: 'number',
          minimum: 0,
          maximum: 95,
          description: 'Alias legado para profitMarginPercent.',
        },
        paymentFeePercent: { type: 'number', minimum: 0, maximum: 100, description: 'Taxa de pagamento em porcentagem.' },
        wasteMarginPercent: { type: 'number', minimum: 0, maximum: 1000, description: 'Percentual de perdas.' },
      },
    },
  },
  {
    name: 'generate_whatsapp_message',
    scope: 'whatsapp:compose',
    summary: 'Gerar Rascunho de Mensagem WhatsApp',
    description: 'Monta texto de mensagem personalizado para enviar ao cliente (cobrança de saldo, pedido pronto ou confirmação).',
    requestBody: {
      type: 'object',
      required: ['recipientName'],
      properties: {
        recipientName: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Nome do cliente.',
        },
        recipientPhone: {
          type: 'string',
          maxLength: 50,
          description: 'Telefone/WhatsApp do cliente.',
        },
        orderNumber: {
          type: 'string',
          maxLength: 100,
          description: 'Número do pedido.',
        },
        messageType: {
          type: 'string',
          enum: ['cobranca_saldo', 'pedido_pronto', 'confirmacao_pedido', 'lembrete_geral'],
          description: 'Tipo de mensagem.',
        },
        customText: {
          type: 'string',
          maxLength: 2000,
          description: 'Observações específicas a incluir no texto.',
        },
      },
    },
  },
  {
    name: 'get_order_form',
    scope: 'orders:draft',
    summary: 'Obter Formulário Estruturado de Pedido',
    description: 'Ao iniciar a criação de um novo pedido sem todos os dados confirmados, chame sempre esta ferramenta para abrir o widget oficial (com múltiplos itens, brinde, permuta, WhatsApp, tags e pagamento) em vez de improvisar formulário próprio. Pré-preenche os dados já informados na conversa.',
    requestBody: {
      type: 'object',
      properties: {
        customerName: {
          type: 'string',
          maxLength: 200,
          description: 'Nome do cliente se já informado.',
        },
        customerPhone: {
          type: 'string',
          maxLength: 50,
          description: 'Telefone ou WhatsApp do cliente se já informado.',
        },
        productCategory: {
          type: 'string',
          maxLength: 100,
          description: 'Categoria opcional do produto (ex: "caixas_milk", "festa_infantil", "convites", "corporativo").',
        },
        deliveryDate: {
          type: 'string',
          maxLength: 10,
          description: 'Data prometida de entrega (AAAA-MM-DD), se já informada.',
        },
        notes: {
          type: 'string',
          maxLength: 2000,
          description: 'Observações ou tema do pedido se já informados.',
        },
      },
    },
  },
  {
    name: 'extract_order_draft',
    scope: 'orders:draft',
    summary: 'Montar Rascunho de Pedido',
    description: 'Extrai dados informados por cliente em conversa e estrutura um rascunho de pedido para conferência. Para efetivar e registrar o pedido no sistema, execute a ação create_order.',
    requestBody: {
      type: 'object',
      properties: {
        customerName: {
          type: 'string',
          maxLength: 200,
          description: 'Nome do cliente.',
        },
        customerPhone: {
          type: 'string',
          maxLength: 50,
          description: 'Telefone do cliente.',
        },
        productSummary: {
          type: 'string',
          maxLength: 1000,
          description: 'Descrição dos itens encomendados.',
        },
        productName: { type: 'string', maxLength: 1000, description: 'Alias para a descrição dos itens.' },
        quantity: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
          description: 'Quantidade.',
        },
        totalPrice: moneyInput('Valor total acertado.', { minimum: 0, maximum: 10000000 }),
        paidAmount: moneyInput('Valor já pago, se informado.', { minimum: 0, maximum: 10000000 }),
        deliveryDate: {
          type: 'string',
          maxLength: 10,
          description: 'Data prometida de entrega (AAAA-MM-DD).',
        },
        theme: {
          type: 'string',
          maxLength: 200,
          description: 'Tema ou paleta de cores.',
        },
        notes: {
          type: 'string',
          maxLength: 2000,
          description: 'Observações de acabamento.',
        },
      },
    },
  },
  {
    name: 'create_order',
    scope: 'orders:create',
    summary: 'Criar e Registrar Novo Pedido no Sistema',
    description: 'Se o usuário iniciar a criação de um novo pedido sem todos os dados confirmados, chame primeiro get_order_form para abrir o widget oficial (com múltiplos itens, brinde, permuta, WhatsApp, tags e pagamento) em vez de improvisar formulário próprio. Mostre uma prévia e peça confirmação explícita antes de registrar. Só informe sucesso quando o pedido tiver sido salvo. Se repetir a chamada após uma falha, preserve os dados enviados. Não mencione os mecanismos internos usados para evitar duplicidade. Não envie paidAmount nem paymentMethod salvo se o usuário disser explicitamente que já recebeu um sinal. Aceita múltiplos itens em items[] (com suporte a brinde isGift) ou o formato legado productName + quantity + totalPrice. Suporta permuta (isExchange). Gera número sequencial (#AAAA-0001), calcula o saldo e define o status como pendente.',
    requestBodyExample: {
      customerName: 'Maria Silva',
      productName: '30 Caixas Milk Personalizadas',
      quantity: 30,
      totalPrice: 240,
      deliveryDate: '2026-12-20',
      idempotencyKey: 'swagger-create-order-001',
      confirmed: false,
    },
    requestBody: {
      type: 'object',
      required: ['customerName', 'deliveryDate', 'idempotencyKey'],
      properties: {
        customerName: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description: 'Nome completo ou primeiro nome do cliente.',
        },
        customerPhone: {
          type: 'string',
          maxLength: 50,
          description: 'Telefone ou WhatsApp do cliente para contato.',
        },
        productName: {
          type: 'string',
          minLength: 1,
          maxLength: 300,
          description: 'Nome e descrição do produto encomendado (obrigatório quando items não for informado).',
        },
        quantity: {
          type: 'integer',
          description: 'Quantidade encomendada (1 a 10000; obrigatório quando items não for informado).',
          minimum: 1,
          maximum: 10000,
        },
        totalPrice: moneyInput('Valor total do pedido em reais (obrigatório quando items não for informado).', { minimum: 0, maximum: 1000000 }),
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Lista de itens do pedido (até 20 itens). Quando informada, calcula automaticamente quantidade total, resumo do produto e valor total.',
          items: {
            type: 'object',
            required: ['name', 'quantity'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 300 },
              quantity: { type: 'integer', minimum: 1, maximum: 10000 },
              unitPrice: moneyInput('Preço unitário deste item em reais (0 para brinde).', { minimum: 0, maximum: 1000000 }),
              isGift: { type: 'boolean', description: 'Se true, marca o item como brinde (preço unitário R$ 0,00).' },
            },
          },
        },
        isExchange: {
          type: 'boolean',
          description: 'Se true, registra o pedido como permuta/parceria (zera cobrança e sinal).',
        },
        exchangeItems: {
          type: 'array',
          maxItems: 20,
          description: 'Itens recebidos em troca na permuta (até 20 itens). Omita status para criar como prometido (promised).',
          items: {
            type: 'object',
            required: ['name', 'quantity'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 200 },
              quantity: { type: 'integer', minimum: 1, maximum: 10000 },
              value: moneyInput('Valor estimado do item recebido (opcional).', { minimum: 0, maximum: 1000000 }),
              status: { type: 'string', enum: ['promised', 'received'], description: 'Status do item de permuta: promised (prometido, padrão) ou received (já recebido).' },
              receivedAt: { type: 'string', maxLength: 50, description: 'Data/hora ISO de recebimento do item (opcional, usado quando status é received).' },
            },
          },
        },
        exchangeNotes: {
          type: 'string',
          maxLength: 1000,
          description: 'Observações ou detalhes da permuta.',
        },
        paidAmount: { ...moneyInput('Valor de entrada ou sinal efetivamente já recebido. Omita se não houve pagamento; exige payments:write.', { minimum: 0, maximum: 1000000 }), default: 0 },
        paymentMethod: {
          type: 'string',
          enum: ['pix', 'dinheiro', 'cartao', 'cartao_credito', 'cartao_debito', 'credito', 'debito', 'transferencia', 'boleto', 'outro', 'outros', 'cash', 'credit', 'debit', 'transfer', 'other'],
          description: 'Forma do pagamento inicial já recebido. Omita quando ainda não houve pagamento; exige payments:write.',
        },
        deliveryDate: {
          type: 'string',
          maxLength: 10,
          description: 'Data limite prometida para entrega no formato AAAA-MM-DD (ou DD/MM/AAAA).',
        },
        theme: {
          type: 'string',
          maxLength: 200,
          description: 'Tema da festa ou personalização (ex: "Safari Baby", "Jardim Encantado").',
        },
        notes: {
          type: 'string',
          maxLength: 2000,
          description: 'Observações de produção, personalização ou instruções especiais.',
        },
        tags: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', maxLength: 50 },
          description: 'Tags adicionais para organizar o pedido. O servidor adiciona uma tag de origem conforme a credencial MCP validada (ChatGPT, API externa ou MCP externo).',
        },
        idempotencyKey: {
          type: 'string',
          minLength: 8,
          maxLength: 128,
          pattern: '^[A-Za-z0-9._:-]{8,128}$',
          description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.',
        },
        confirmed: {
          type: 'boolean',
          description: 'Use false para preparar a prévia e true somente após confirmação explícita. Preserve os mesmos dados entre as chamadas.',
        },
      },
    },
  },
  {
    name: 'get_order_edit_form',
    scope: 'orders:update',
    summary: 'Abrir edição de pedido',
    description: 'Carrega o pedido e apresenta de imediato todas as opções editáveis: cliente, telefone, itens (produto, quantidade e preço unitário), prazo, tema, observações e etapa de produção. Não pergunte qual campo ou item a pessoa quer editar antes de mostrar essas opções. Convide a pessoa a alterar um ou vários campos na mesma solicitação e use o formulário visual quando disponível. O total é recalculado pelos itens; pagamentos existentes são preservados. Alterações exigem prévia e confirmação explícita.',
    requestBody: {
      type: 'object',
      required: ['orderNumber'],
      properties: {
        orderNumber: { type: 'string', minLength: 1, maxLength: 100, description: 'Número mostrado ao usuário (ex.: #2026-0042 ou 2026-0042) ou ID interno do documento.' },
      },
    },
  },
  {
    name: 'update_order',
    scope: 'orders:update',
    summary: 'Editar um Pedido Existente',
    description: 'Mostra uma prévia das alterações. Só grave após apresentar as mudanças e receber confirmação explícita; preserve os mesmos dados caso precise repetir a chamada. REGRA PARA ADICIONAR OU ALTERAR PRODUTOS: Se o usuário pedir para adicionar um novo item ou alterar produtos, NUNCA concatene o novo item no campo productName; em vez disso, consulte get_order_edit_form e envie a lista completa no campo items (preservando os existingIndex dos itens existentes e incluindo o novo item com seu name, quantity e unitPrice). O total e a quantidade geral são recalculados automaticamente pelos itens. Não registra nem altera pagamentos recebidos. Não mencione controles internos de concorrência ou de repetição.',
    requestBody: {
      type: 'object',
      required: ['orderNumber'],
      properties: {
        orderNumber: { type: 'string', description: 'Número do pedido, por exemplo #2026-0042, ou ID do documento.' },
        customerName: { type: 'string', maxLength: 200, description: 'Novo nome do cliente, se for alterar.' },
        customerPhone: { type: 'string', maxLength: 50, description: 'Novo telefone/WhatsApp, se for alterar.' },
        productName: { type: 'string', maxLength: 300, description: 'Descrição do produto principal para pedidos simples de item único. NÃO utilize este campo para adicionar itens ao pedido nem para listar múltiplos produtos; para adicionar ou alterar itens use sempre o array items.' },
        quantity: { type: 'integer', minimum: 1, maximum: 10000, description: 'Nova quantidade.' },
        totalPrice: moneyInput('Novo valor total do pedido em reais. Informe este campo OU unitPrice, nunca ambos.', { minimum: 0, maximum: 10000000 }),
        unitPrice: moneyInput('Novo valor por unidade em reais. O backend calcula o total multiplicando pela quantidade final do pedido. Informe este campo OU totalPrice, nunca ambos.', { minimum: 0, maximum: 1000000 }),
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Substitui a lista de itens do pedido (até 20 itens). Use sempre este campo para adicionar itens a um pedido ou editar produtos individuais. Para adicionar um item a um pedido existente: consulte get_order_edit_form, inclua os itens existentes (mantendo seu existingIndex, name, quantity e unitPrice) e adicione o novo item com seu name, quantity e unitPrice (sem existingIndex). Não combine com quantidade geral, totalPrice ou unitPrice.',
          items: {
            type: 'object',
            required: ['name', 'quantity'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 300 },
              quantity: { type: 'integer', minimum: 1, maximum: 10000 },
              unitPrice: moneyInput('Preço unitário deste item em reais (0 para brinde).', { minimum: 0, maximum: 1000000 }),
              price: moneyInput('Opcional: subtotal exato deste item em reais. Se informado, preserva centavos exatos de itens legados.', { minimum: 0, maximum: 10000000 }),
              isGift: { type: 'boolean', description: 'Se true, marca o item como brinde (preço unitário R$ 0,00).' },
              existingIndex: { type: 'integer', minimum: 0, maximum: 19, description: 'Campo interno: índice do item carregado por get_order_edit_form. Preserve ao editar um item existente; omita para item novo.' },
            },
          },
        },
        isExchange: { type: 'boolean', description: 'Se true, define o pedido como permuta/parceria (zera cobrança e sinal); se false, reverte para pedido comum.' },
        exchangeItems: {
          type: 'array',
          maxItems: 20,
          description: 'Itens recebidos em troca na permuta (até 20 itens). Ao editar itens existentes, consulte get_order_edit_form e preserve existingIndex, status e receivedAt; omita existingIndex para item novo (nasce como promised).',
          items: {
            type: 'object',
            required: ['name', 'quantity'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 200 },
              quantity: { type: 'integer', minimum: 1, maximum: 10000 },
              value: moneyInput('Valor estimado do item recebido (opcional).', { minimum: 0, maximum: 1000000 }),
              status: { type: 'string', enum: ['promised', 'received'], description: 'Status do item de permuta: promised (prometido) ou received (recebido). Omita com existingIndex para preservar o estado atual.' },
              receivedAt: { type: 'string', maxLength: 50, description: 'Data/hora ISO de recebimento do item (opcional; preservada automaticamente quando o status permanece received).' },
              existingIndex: { type: 'integer', minimum: 0, maximum: 19, description: 'Campo interno: índice do item carregado por get_order_edit_form. Preserve ao editar um item existente; omita para item novo.' },
            },
          },
        },
        exchangeNotes: { type: 'string', maxLength: 1000, description: 'Observações ou detalhes da permuta.' },
        tags: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', maxLength: 50 },
          description: 'Tags adicionais para organizar o pedido.',
        },
        deliveryDate: { type: 'string', description: 'Novo prazo no formato AAAA-MM-DD ou DD/MM/AAAA.' },
        theme: { type: 'string', maxLength: 200, description: 'Novo tema do pedido.' },
        notes: { type: 'string', maxLength: 1000, description: 'Novas observações de produção.' },
        expectedVersion: { type: 'integer', minimum: 1, description: 'Versão obtida no formulário/consulta. Obrigatória ao alterar.' },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia. Use true somente depois que o usuário confirmar explicitamente as alterações apresentadas.' },
      },
    },
  },
  {
    name: 'add_order_item',
    scope: 'orders:update',
    summary: 'Adicionar Item a um Pedido Existente',
    description: 'Adiciona um novo produto/item individualmente a um pedido existente, preservando todos os itens atuais e recalculando o total e a quantidade automaticamente. Mostra uma prévia das alterações antes de gravar. Só grave após apresentar as mudanças e receber confirmação explícita do usuário.',
    requestBody: {
      type: 'object',
      required: ['orderNumber', 'name', 'quantity'],
      properties: {
        orderNumber: { type: 'string', description: 'Número do pedido, por exemplo #2026-0042, ou ID do documento.' },
        name: { type: 'string', minLength: 1, maxLength: 300, description: 'Nome ou descrição do novo item a ser adicionado.' },
        quantity: { type: 'integer', minimum: 1, maximum: 10000, description: 'Quantidade do novo item (número inteiro >= 1).' },
        unitPrice: moneyInput('Preço unitário do novo item em reais (ex: 44,00 ou 44; 0 para brinde).', { minimum: 0, maximum: 1000000 }),
        price: moneyInput('Opcional: subtotal do item em reais caso queira fixar um valor total específico.', { minimum: 0, maximum: 10000000 }),
        isGift: { type: 'boolean', description: 'Se true, marca o novo item como brinde (preço unitário R$ 0,00).' },
        expectedVersion: { type: 'integer', minimum: 1, description: 'Versão atual do pedido obtida na prévia. Opcional na prévia (confirmed=false); OBRIGATÓRIA ao confirmar (confirmed=true) para garantir controle de concorrência e evitar sobrescrever alterações concorrentes.' },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false (padrão) para gerar a prévia com o item adicionado e o novo total. Use true somente após o usuário confirmar explicitamente.' },
      },
    },
  },
  {
    name: 'update_order_status',
    scope: 'orders:update',
    summary: 'Atualizar Etapa de Produção',
    description: 'Altera a etapa do pedido entre pendente, em produção, concluído e cancelado (incluindo cancelamento com cancelReason opcional e reabertura). Mostre a prévia e só salve após confirmação explícita. Não mencione controles internos de concorrência ou de repetição.',
    requestBody: {
      type: 'object',
      required: ['orderNumber', 'status', 'expectedVersion', 'idempotencyKey'],
      properties: {
        orderNumber: { type: 'string', minLength: 1, maxLength: 128 },
        status: { type: 'string', enum: ['pending', 'in-progress', 'completed', 'cancelled'], description: 'Etapa de destino. Suporta avanço, cancelamento (cancelled) e reabertura (pending ou in-progress).' },
        cancelReason: { type: 'string', maxLength: 500, description: 'Motivo opcional do cancelamento quando status="cancelled".' },
        expectedVersion: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia e true somente após confirmação explícita.' },
      },
    },
  },
  {
    name: 'archive_order',
    scope: 'orders:update',
    summary: 'Arquivar Pedido Concluído e Pago',
    description: 'Arquiva um pedido concluído (completed) e integralmente pago (paid, incluindo permutas). Mostre a prévia e só salve após confirmação explícita.',
    requestBody: {
      type: 'object',
      required: ['orderNumber', 'expectedVersion', 'idempotencyKey'],
      properties: {
        orderNumber: { type: 'string', minLength: 1, maxLength: 128 },
        expectedVersion: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia e true somente após confirmação explícita.' },
      },
    },
  },
  {
    name: 'unarchive_order',
    scope: 'orders:update',
    summary: 'Desarquivar Pedido',
    description: 'Restaura um pedido arquivado para a fila principal. Mostre a prévia e só salve após confirmação explícita.',
    requestBody: {
      type: 'object',
      required: ['orderNumber', 'expectedVersion', 'idempotencyKey'],
      properties: {
        orderNumber: { type: 'string', minLength: 1, maxLength: 128 },
        expectedVersion: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia e true somente após confirmação explícita.' },
      },
    },
  },
  {
    name: 'update_delivery_details',
    scope: 'orders:update',
    summary: 'Alterar Data ou Observação de Entrega',
    description: 'Apresenta uma prévia da alteração de entrega e só grava após confirmação explícita.',
    requestBody: {
      type: 'object',
      required: ['orderNumber', 'expectedVersion', 'idempotencyKey'],
      properties: {
        orderNumber: { type: 'string', minLength: 1, maxLength: 128 },
        deliveryDate: { type: 'string', minLength: 10, maxLength: 10, description: 'Nova data (AAAA-MM-DD).' },
        notes: { type: 'string', maxLength: 1000, description: 'Observação operacional opcional da entrega.' },
        expectedVersion: { type: 'integer', minimum: 1 },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia e true após confirmação explícita.' },
      },
    },
  },
  {
    name: 'query_order_payments',
    scope: 'payments:read',
    summary: 'Consultar Pagamentos de um Pedido',
    description: 'Consulta valores, saldo e histórico de pagamentos do pedido no escopo autorizado do usuário.',
    requestBody: {
      type: 'object',
      required: ['orderNumber'],
      properties: {
        orderNumber: { type: 'string', description: 'Número do pedido ou ID do documento.' },
      },
    },
  },
  {
    name: 'get_order_payment_form',
    scope: 'payments:write',
    summary: 'Abrir formulário de pagamento',
    description: 'Carrega o pedido autorizado e abre um formulário para informar valor, forma de pagamento e observação. O registro exige revisão e confirmação explícita.',
    requestBody: {
      type: 'object',
      required: ['orderNumber'],
      properties: { orderNumber: { type: 'string', minLength: 1, maxLength: 100, description: 'Número mostrado ao usuário ou ID do pedido.' } },
    },
  },
  {
    name: 'register_order_payment',
    scope: 'payments:write',
    summary: 'Registrar Pagamento Recebido',
    description: 'Apresenta uma prévia do lançamento e atualiza o saldo e o histórico financeiro. Só registre após a pessoa confirmar o valor, o pedido e a forma de pagamento. Se precisar repetir a chamada, preserve os dados internamente; não explique esse procedimento à pessoa.',
    requestBody: {
      type: 'object',
      required: ['orderNumber', 'amount', 'method', 'idempotencyKey'],
      properties: {
        orderNumber: { type: 'string', description: 'Número do pedido ou ID do documento.' },
        amount: moneyInput('Valor recebido em reais.', { exclusiveMinimum: 0 }),
        method: { type: 'string', enum: ['pix', 'cash', 'credit', 'debit', 'transfer', 'dinheiro', 'cartao', 'cartao_credito', 'cartao_debito', 'credito', 'debito', 'transferencia', 'boleto', 'outro', 'outros', 'other'], description: 'Forma de pagamento.' },
        notes: { type: 'string', maxLength: 300, description: 'Referência ou observação opcional.' },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia. Use true somente depois que o usuário confirmar explicitamente o lançamento.' },
      },
    },
  },
  {
    name: 'create_customer',
    scope: 'customers:create',
    summary: 'Cadastrar Cliente',
    description: 'Apresenta uma prévia do cadastro. Só salve após mostrar os dados e receber confirmação explícita. Se já houver cliente com o telefone, use update_customer para editar o cadastro existente.',
    requestBody: {
      type: 'object',
      required: ['name', 'idempotencyKey'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Nome completo do cliente.' },
        phone: { type: 'string', maxLength: 50, description: 'Telefone ou WhatsApp.' },
        email: { type: 'string', maxLength: 254, description: 'E-mail.' },
        street: { type: 'string', maxLength: 200, description: 'Rua ou avenida.' },
        number: { type: 'string', maxLength: 30, description: 'Número do endereço.' },
        complement: { type: 'string', maxLength: 100, description: 'Complemento.' },
        city: { type: 'string', maxLength: 100, description: 'Cidade.' },
        state: { type: 'string', maxLength: 50, description: 'Estado ou UF.' },
        zipCode: { type: 'string', maxLength: 20, description: 'CEP.' },
        country: { type: 'string', maxLength: 100, description: 'País.' },
        birthday: { type: 'string', maxLength: 10, description: 'Aniversário em AAAA-MM-DD.' },
        status: { type: 'string', enum: ['active', 'vip', 'recurring', 'defaulter', 'partner'], description: 'Categoria do cliente.' },
        notes: { type: 'string', maxLength: 1000, description: 'Observações sobre o atendimento.' },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia. Use true somente depois que o usuário confirmar explicitamente o cadastro.' },
      },
    },
  },
  {
    name: 'update_customer',
    scope: 'customers:update',
    summary: 'Editar Cliente',
    description: 'Apresenta uma prévia das alterações. Só salve após mostrar os dados e receber confirmação explícita. Atualiza apenas campos fornecidos e preserva os demais.',
    requestBody: {
      type: 'object',
      required: ['customerId', 'idempotencyKey'],
      properties: {
        customerId: { type: 'string', description: 'ID retornado por query_customers.' },
        name: { type: 'string', minLength: 1, maxLength: 200, description: 'Novo nome.' },
        phone: { type: 'string', maxLength: 50, description: 'Novo telefone ou WhatsApp.' },
        email: { type: 'string', maxLength: 254, description: 'Novo e-mail.' },
        street: { type: 'string', maxLength: 200, description: 'Rua ou avenida.' },
        number: { type: 'string', maxLength: 30, description: 'Número do endereço.' },
        complement: { type: 'string', maxLength: 100, description: 'Complemento.' },
        city: { type: 'string', maxLength: 100, description: 'Cidade.' },
        state: { type: 'string', maxLength: 50, description: 'Estado ou UF.' },
        zipCode: { type: 'string', maxLength: 20, description: 'CEP.' },
        country: { type: 'string', maxLength: 100, description: 'País.' },
        birthday: { type: 'string', maxLength: 10, description: 'Aniversário em AAAA-MM-DD.' },
        status: { type: 'string', enum: ['active', 'vip', 'recurring', 'defaulter', 'partner'], description: 'Categoria do cliente.' },
        notes: { type: 'string', maxLength: 1000, description: 'Observações sobre o atendimento.' },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para prévia. Use true somente depois que o usuário confirmar explicitamente as alterações.' },
      },
    },
  },
  {
    name: 'search_gallery_portfolio',
    scope: 'gallery:read',
    summary: 'Consultar Portfólio / Acervo',
    description: 'Pesquisa itens e fotos produzidos no acervo do ateliê.',
    requestBody: {
      type: 'object',
      properties: {
        searchTerm: {
          type: 'string',
          description: 'Termo de busca (tema, tipo de peça ou técnica).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          description: 'Quantidade máxima (padrão 8).',
          default: 8,
        },
      },
    },
  },
  {
    name: 'get_user_summary',
    scope: 'team:read',
    summary: 'Auditar Desempenho da Equipe',
    description: 'Consulta pedidos e produtividade de um colaborador específico (restrito a administradores).',
    requestBody: {
      type: 'object',
      required: ['userIdentifier'],
      properties: {
        userIdentifier: {
          type: 'string',
          description: 'Nome, email ou identificador do colaborador.',
        },
      },
    },
  },
  {
    name: 'calculate_artisan_pricing',
    scope: 'pricing:estimate',
    summary: 'Calculadora de Precificação Avançada de Artesanato',
    description: 'Calcula sugestão de preço usando Markup sobre Custo ou Margem sobre Venda, insumos do estoque, horas de trabalho, custos fixos, taxa de pagamento e sugestão de sinal/entrada (30%, 50%, 100%).',
    requestBody: {
      type: 'object',
      required: ['productName', 'quantity'],
      properties: {
        productName: { type: 'string', description: 'Nome do produto artesanal ou encomenda.' },
        quantity: { type: 'integer', minimum: 1, maximum: 100000, description: 'Quantidade encomendada.' },
        pricingMode: { type: 'string', enum: ['margem', 'markup'], default: 'margem', description: 'Modo de precificação: margem (% de margem de lucro sobre o preço de venda - PADRÃO DO SISTEMA) ou markup (multiplicador sobre o custo).' },
        markupPercent: { type: 'number', minimum: 0, maximum: 1000, default: 100, description: 'Percentual de markup sobre o custo total (ex: 100% dobra o custo).' },
        profitMarginPercent: { type: 'number', minimum: 0, maximum: 95, default: 50, description: 'Percentual de margem de lucro sobre a venda.' },
        items: {
          type: 'array',
          description: 'Lista de insumos utilizados na composição do produto.',
          items: {
            type: 'object',
            required: ['name', 'quantity', 'unitCost'],
            properties: {
              name: { type: 'string', description: 'Nome do insumo ou matéria-prima.' },
              quantity: { type: 'number', minimum: 0.001, description: 'Quantidade consumida.' },
              unitCost: { type: 'number', minimum: 0, description: 'Custo unitário do insumo.' },
            },
          },
        },
        laborTimeMinutes: { type: 'number', minimum: 0, maximum: 60000, description: 'Tempo total de confecção em minutos.' },
        hourlyRate: { type: 'number', minimum: 0, maximum: 10000, description: 'Valor da hora de trabalho do artesão (R$/hora).' },
        paymentMethod: { type: 'string', enum: ['pix', 'cash', 'credit', 'debit', 'transfer', 'dinheiro', 'cartao', 'cartao_credito', 'cartao_debito', 'credito', 'debito', 'transferencia', 'outro', 'outros', 'other'], default: 'pix', description: 'Forma prevista; o percentual da taxa é informado separadamente ou usa a configuração geral do ateliê.' },
        paymentFeePercent: { type: 'number', minimum: 0, maximum: 100, description: 'Taxa específica de pagamento (%), sobrescreve a configuração do ateliê.' },
        depositOption: { type: 'string', enum: ['50', '30', '100', 'custom'], default: '50', description: 'Opção de sinal/entrada para início da confecção.' },
      },
    },
  },
  {
    name: 'list_supplies',
    scope: 'supplies:read',
    summary: 'Consultar Insumos & Estoque do Ateliê',
    description: 'Retorna matérias-primas e insumos cadastrados no estoque do ateliê com preço pago, custo unitário e estoque disponível.',
    requestBody: {
      type: 'object',
      properties: {
        searchTerm: { type: 'string', maxLength: 200, description: 'Filtro por nome ou categoria do insumo.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 50, description: 'Limite de insumos a retornar.' },
      },
    },
  },
  {
    name: 'list_pricing_models',
    scope: 'pricing:models:read',
    summary: 'Listar Modelos Salvos & Receitas',
    description: 'Lista modelos e receitas de composição salvas no ateliê para reutilização na calculadora.',
    requestBody: {
      type: 'object',
      properties: {
        searchTerm: { type: 'string', maxLength: 200, description: 'Filtro por nome do produto ou categoria.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
  {
    name: 'get_pricing_model',
    scope: 'pricing:models:read',
    summary: 'Consultar Detalhes de Modelo Salvo',
    description: 'Obtém a composição completa de insumos, custos e parâmetro de margem/markup de um modelo de produto salvo.',
    requestBody: {
      type: 'object',
      required: ['modelId'],
      properties: {
        modelId: { type: 'string', description: 'ID do modelo/receita de precificação.' },
      },
    },
  },
  {
    name: 'save_pricing_model',
    scope: 'pricing:models:write',
    summary: 'Salvar ou Atualizar Modelo de Precificação',
    description: 'Cria ou atualiza uma receita/modelo de produto salvo com seus insumos e método de cálculo.',
    requestBody: {
      type: 'object',
      required: ['productName', 'idempotencyKey'],
      properties: {
        modelId: { type: 'string', description: 'ID para atualização. Se omitido, cria um novo modelo.' },
        productName: { type: 'string', minLength: 1, maxLength: 200, description: 'Nome da composição / modelo.' },
        category: { type: 'string', maxLength: 100, default: 'papelaria_festa' },
        pricingMethod: { type: 'string', enum: ['markup_on_cost', 'margin_on_sale'], default: 'markup_on_cost' },
        profitMarginPercent: { type: 'number', minimum: 0, maximum: 1000, default: 100 },
        wasteMarginPercent: { type: 'number', minimum: 0, maximum: 1000 },
        laborMode: { type: 'string', enum: ['time', 'proportional'] },
        proportionalPercent: { type: 'number', minimum: 0, maximum: 1000, description: 'Percentual de mão de obra calculado sobre os materiais quando laborMode=proportional.' },
        productionTimeMinutes: { type: 'number', minimum: 0, maximum: 60000 },
        setupTimeMinutes: { type: 'number', minimum: 0, maximum: 60000 },
        paymentFeePercent: { type: 'number', minimum: 0, maximum: 100 },
        isKit: { type: 'boolean' },
        kitComponents: { type: 'array', maxItems: 100, items: { type: 'object', required: ['recipeId', 'recipeName', 'quantity', 'unitCost', 'suggestedUnitPrice'], properties: { recipeId: { type: 'string', maxLength: 128 }, recipeName: { type: 'string', maxLength: 200 }, quantity: { type: 'number', minimum: 0.001 }, unitCost: { type: 'number', minimum: 0 }, suggestedUnitPrice: { type: 'number', minimum: 0 } } } },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['supplyName', 'quantity', 'unitCost'],
            properties: {
              supplyId: { type: 'string' },
              supplyName: { type: 'string' },
              quantity: { type: 'number', minimum: 0.001 },
              unitCost: { type: 'number', minimum: 0 },
              unit: { type: 'string', enum: ['folha', 'metro', 'cm', 'unidade', 'ml', 'g', 'pacote', 'rolo', 'kit', 'par'] },
              piecesPerSheet: { type: 'number', minimum: 0.001 },
            },
          },
        },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'get_quote_form',
    scope: 'quotes:write',
    summary: 'Abrir formulário de orçamento',
    description: 'Abre um formulário para criar um orçamento ou, quando quoteNumber for informado, editar um orçamento ainda editável. A gravação sempre passa por prévia e confirmação.',
    requestBody: {
      type: 'object',
      properties: { quoteNumber: { type: 'string', maxLength: 100, description: 'Número ou ID do orçamento para editar. Omita para criar um novo.' } },
    },
  },
  {
    name: 'query_quotes',
    scope: 'quotes:read',
    summary: 'Consultar Orçamentos Enviados',
    description: 'Pesquisa orçamentos formais por cliente, status (rascunho, enviado, pendente, aprovado, recusado/cancelado) ou termo de busca.',
    requestBody: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['all', 'draft', 'sent', 'pending', 'approved', 'rejected', 'cancelled', 'expired'], default: 'all' },
        searchTerm: { type: 'string', maxLength: 200, description: 'Nome do cliente ou número do orçamento (#ORC-...).' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
  {
    name: 'create_quote',
    scope: 'quotes:write',
    summary: 'Criar Novo Orçamento Formal',
    description: 'Gera e registra um orçamento formal com número sequencial (#ORC-0001), múltiplos itens (1 a 20, com suporte a brinde isGift), desconto (fixo ou percentual), permuta (isExchange), prazo/forma de entrega e condições de pagamento.',
    requestBody: {
      type: 'object',
      required: ['customerName', 'idempotencyKey'],
      properties: {
        customerName: { type: 'string', minLength: 1, maxLength: 200, description: 'Nome do cliente.' },
        customerPhone: { type: 'string', maxLength: 50, description: 'Telefone/WhatsApp do cliente.' },
        customerId: { type: 'string', maxLength: 128, description: 'ID do cliente vinculado, quando já conhecido.' },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Lista de itens do orçamento (1 a 20 itens, com suporte a brinde isGift).',
          items: {
            type: 'object',
            required: ['name', 'quantity'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 300 },
              quantity: { type: 'integer', minimum: 1, maximum: 10000 },
              unitPrice: moneyInput('Preço unitário do item em reais (0 para brinde).', { minimum: 0, maximum: 1000000 }),
              isGift: { type: 'boolean', description: 'Se true, marca o item como brinde (preço unitário R$ 0,00).' },
            },
          },
        },
        productName: { type: 'string', minLength: 1, maxLength: 300, description: 'Nome do produto (retrocompatibilidade para item único quando items não for informado).' },
        quantity: { type: 'integer', minimum: 1, maximum: 10000, default: 1, description: 'Quantidade (retrocompatibilidade para item único quando items não for informado).' },
        totalPrice: moneyInput('Valor total do orçamento em reais (obrigatório quando items não for informado).', { minimum: 0, maximum: 100000000 }),
        discount: moneyInput('Valor do desconto (percentual de 0 a 100 ou valor fixo em reais).', { minimum: 0, maximum: 100000000 }),
        discountType: { type: 'string', enum: ['fixed', 'percent'], default: 'percent', description: 'Tipo do desconto: fixed (reais) ou percent (percentual).' },
        deliveryDate: { type: 'string', maxLength: 10, description: 'Prazo de entrega estimado no formato AAAA-MM-DD (ou DD/MM/AAAA).' },
        deliveryType: { type: 'string', enum: ['pickup', 'delivery'], description: 'Forma de entrega: pickup (retirada) ou delivery (entrega).' },
        deliveryAddress: { type: 'string', maxLength: 500, description: 'Endereço de entrega quando deliveryType for delivery.' },
        paymentCondition: { type: 'string', maxLength: 300, description: 'Condições de pagamento combinadas com o cliente.' },
        depositPercentage: { type: 'number', minimum: 0, maximum: 100, default: 50, description: 'Percentual de entrada/sinal exigido.' },
        paymentMethod: { type: 'string', enum: ['pix', 'cartao', 'dinheiro'], default: 'pix' },
        isExchange: { type: 'boolean', description: 'Se true, marca o orçamento como permuta/parceria (permite 100% brindes e zera cobrança ao converter).' },
        exchangeNotes: { type: 'string', maxLength: 1000, description: 'Observações ou detalhes da permuta.' },
        tags: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', maxLength: 50 },
          description: 'Tags adicionais para organizar o orçamento.',
        },
        status: { type: 'string', enum: ['draft', 'sent'], default: 'draft', description: 'Status inicial do orçamento.' },
        validUntil: { type: 'string', maxLength: 10, description: 'Validade da proposta no formato AAAA-MM-DD.' },
        notes: { type: 'string', maxLength: 2000 },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'update_quote',
    scope: 'quotes:write',
    summary: 'Editar Orçamento Existente',
    description: 'Edita dados comerciais, itens (1 a 20, com suporte a brinde isGift), desconto, permuta, prazo/endereço de entrega, tags e validade de um orçamento ainda não convertido ou cancelado. Exige prévia e confirmação explícita.',
    requestBody: {
      type: 'object',
      required: ['quoteNumber', 'idempotencyKey'],
      properties: {
        quoteNumber: { type: 'string', minLength: 1, maxLength: 100, description: 'Número do orçamento (ex: #ORC-0001) ou ID do documento.' },
        customerName: { type: 'string', minLength: 1, maxLength: 200, description: 'Novo nome do cliente.' },
        customerPhone: { type: 'string', maxLength: 50, nullable: true, description: 'Novo telefone/WhatsApp do cliente.' },
        customerId: { type: 'string', maxLength: 128, nullable: true, description: 'ID do cliente vinculado.' },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Substitui a lista de itens do orçamento (1 a 20 itens, com suporte a brinde isGift).',
          items: {
            type: 'object',
            required: ['name', 'quantity'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 300 },
              quantity: { type: 'integer', minimum: 1, maximum: 10000 },
              unitPrice: moneyInput('Preço unitário do item em reais (0 para brinde).', { minimum: 0, maximum: 1000000 }),
              isGift: { type: 'boolean', description: 'Se true, marca o item como brinde (preço unitário R$ 0,00).' },
            },
          },
        },
        totalPrice: moneyInput('Total conferido após edição (opcional; recalculado automaticamente pelos itens e desconto).', { minimum: 0, maximum: 100000000 }),
        discount: { ...moneyInput('Valor do desconto.', { minimum: 0, maximum: 100000000 }), nullable: true },
        discountType: { type: 'string', enum: ['fixed', 'percent'], nullable: true },
        deliveryDate: { type: 'string', maxLength: 10, nullable: true, description: 'Prazo de entrega no formato AAAA-MM-DD (ou DD/MM/AAAA).' },
        deliveryType: { type: 'string', enum: ['pickup', 'delivery'], nullable: true },
        deliveryAddress: { type: 'string', maxLength: 500, nullable: true },
        paymentCondition: { type: 'string', maxLength: 300, nullable: true },
        isExchange: { type: 'boolean' },
        exchangeNotes: { type: 'string', maxLength: 1000, nullable: true },
        tags: {
          type: 'array',
          maxItems: 20,
          nullable: true,
          items: {
            anyOf: [
              { type: 'string', maxLength: 50 },
              {
                type: 'object',
                required: ['name'],
                additionalProperties: false,
                properties: {
                  name: { type: 'string', minLength: 1, maxLength: 50 },
                  color: { type: 'string', maxLength: 100 },
                },
              },
            ],
          },
          description: 'Tags como nomes de texto ou objetos { name, color } para preservar a cor de tags existentes.',
        },
        validUntil: { type: 'string', maxLength: 10, nullable: true, description: 'Validade no formato AAAA-MM-DD.' },
        notes: { type: 'string', maxLength: 2000, nullable: true },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', description: 'Use false para preparar a prévia e true somente após confirmação explícita.' },
      },
    },
  },
  {
    name: 'update_quote_status',
    scope: 'quotes:write',
    summary: 'Atualizar Status do Orçamento',
    description: 'Altera o status de um orçamento (draft, sent, approved, rejected, cancelled, expired) gravando timestamps, ou converte atomicamente o orçamento aprovado em pedido (exige permissão de pedidos).',
    requestBody: {
      type: 'object',
      required: ['quoteNumber', 'status', 'idempotencyKey'],
      properties: {
        quoteNumber: { type: 'string', description: 'Número do orçamento (ex: #ORC-0001) ou ID.' },
        status: { type: 'string', enum: ['draft', 'sent', 'approved', 'rejected', 'cancelled', 'expired'] },
        convertToOrder: { type: 'boolean', default: false, description: 'Se true e status=approved, gera automaticamente o pedido na fila de produção.' },
        deliveryDate: { type: 'string', maxLength: 10, description: 'Data de entrega caso o orçamento seja convertido em pedido.' },
        idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$', description: 'Campo interno: gere e preencha em silêncio; nunca peça, mostre ou explique este valor à pessoa.' },
        confirmed: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'list_store_products',
    scope: 'store:read',
    summary: 'Consultar Produtos da Lojinha Virtual',
    description: 'Consulta o catálogo de produtos cadastrados na vitrine virtual / loja online.',
    requestBody: {
      type: 'object',
      properties: {
        searchTerm: { type: 'string', maxLength: 200 },
        category: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
    },
  },
  { name: 'list_products', scope: 'products:read', summary: 'Consultar Produtos Internos', description: 'Lista produtos do catálogo interno conforme o escopo autorizado.', requestBody: { type: 'object', properties: { searchTerm: { type: 'string', maxLength: 200 }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 } } } },
  { name: 'create_product', scope: 'products:write', summary: 'Cadastrar Produto Interno', description: 'Apresenta prévia e cadastra produto interno após confirmação.', requestBody: { type: 'object', required: ['name', 'idempotencyKey'], properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$' }, unitPrice: moneyInput('Preço unitário em reais.', { minimum: 0, maximum: 1000000 }), description: { type: 'string', maxLength: 4000 }, category: { type: 'string', maxLength: 100 }, isPublic: { type: 'boolean' }, leadTimeDays: { type: 'integer', minimum: 0, maximum: 3650 }, badge: { type: 'string', maxLength: 80 }, isCustomizable: { type: 'boolean' }, confirmed: { type: 'boolean' } } } },
  { name: 'update_product', scope: 'products:write', summary: 'Editar Produto Interno', description: 'Apresenta prévia e atualiza os campos fornecidos após confirmação.', requestBody: { type: 'object', required: ['productId'], properties: { productId: { type: 'string', minLength: 1, maxLength: 128 }, name: { type: 'string', minLength: 1, maxLength: 200 }, unitPrice: moneyInput('Preço unitário em reais.', { minimum: 0, maximum: 1000000 }), description: { type: 'string', maxLength: 4000 }, category: { type: 'string', maxLength: 100 }, isPublic: { type: 'boolean' }, leadTimeDays: { type: 'integer', minimum: 0, maximum: 3650 }, badge: { type: 'string', maxLength: 80 }, isCustomizable: { type: 'boolean' }, confirmed: { type: 'boolean' } } } },
  { name: 'create_store_product', scope: 'store:write', summary: 'Cadastrar Produto na Vitrine', description: 'Cria produto de vitrine mantendo active e status coerentes.', requestBody: { type: 'object', required: ['name', 'price', 'idempotencyKey'], properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$' }, price: moneyInput('Preço da vitrine em reais.', { exclusiveMinimum: 0, maximum: 1000000 }), category: { type: 'string', maxLength: 100 }, description: { type: 'string', maxLength: 4000 }, imageUrl: { type: 'string', maxLength: 2048 }, leadTimeDays: { type: 'integer', minimum: 0, maximum: 3650 }, badge: { type: 'string', maxLength: 80 }, isCustomizable: { type: 'boolean' }, status: { type: 'string', enum: ['active', 'paused', 'hidden'] }, order: { type: 'number' }, internalProductId: { type: 'string', maxLength: 128 }, confirmed: { type: 'boolean' } } } },
  { name: 'update_store_product', scope: 'store:write', summary: 'Editar Produto da Vitrine', description: 'Atualiza produto e sincroniza active/status quando o estado muda.', requestBody: { type: 'object', required: ['productId'], properties: { productId: { type: 'string', minLength: 1, maxLength: 128 }, name: { type: 'string', minLength: 1, maxLength: 200 }, price: moneyInput('Preço em reais.', { exclusiveMinimum: 0, maximum: 1000000 }), category: { type: 'string', maxLength: 100 }, description: { type: 'string', maxLength: 4000 }, imageUrl: { type: 'string', maxLength: 2048 }, leadTimeDays: { type: 'integer', minimum: 0, maximum: 3650 }, badge: { type: 'string', maxLength: 80 }, isCustomizable: { type: 'boolean' }, status: { type: 'string', enum: ['active', 'paused', 'hidden'] }, active: { type: 'boolean' }, order: { type: 'number' }, internalProductId: { type: 'string', maxLength: 128 }, confirmed: { type: 'boolean' } } } },
  { name: 'toggle_store_product_status', scope: 'store:write', summary: 'Alterar Status de Produto da Vitrine', description: 'Altera status e active juntos para manter a publicação consistente.', requestBody: { type: 'object', required: ['productId', 'status'], properties: { productId: { type: 'string', minLength: 1, maxLength: 128 }, status: { type: 'string', enum: ['active', 'paused', 'hidden'] }, confirmed: { type: 'boolean' } } } },
  { name: 'list_catalog_orders', scope: 'store:read', summary: 'Consultar Pedidos da Lojinha', description: 'Lista pedidos recebidos pela vitrine.', requestBody: { type: 'object', properties: { status: { type: 'string', enum: ['all', 'received', 'in_contact', 'converted', 'cancelled'] }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 } } } },
  { name: 'update_catalog_order_status', scope: 'store:write', summary: 'Atualizar Atendimento de Pedido da Lojinha', description: 'Atualiza status permitido do pedido recebido, sem alterar pedidos já convertidos.', requestBody: { type: 'object', required: ['catalogOrderId', 'status', 'idempotencyKey'], properties: { catalogOrderId: { type: 'string', minLength: 1, maxLength: 128 }, status: { type: 'string', enum: ['received', 'in_contact', 'cancelled'] }, idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$' }, confirmed: { type: 'boolean' } } } },
  { name: 'convert_catalog_order_to_order', scope: 'store:write', requiredScopes: ['store:write', 'orders:create'], summary: 'Converter Pedido da Lojinha em Pedido de Produção', description: 'Requer store:write e orders:create. Converte uma única vez, valida preços antigos dentro da transação e atualiza pedido, ledger e vínculo.', requestBody: { type: 'object', required: ['catalogOrderId', 'customerName', 'deliveryDate', 'idempotencyKey'], properties: { catalogOrderId: { type: 'string', minLength: 1, maxLength: 128 }, customerName: { type: 'string', minLength: 1, maxLength: 200 }, customerPhone: { type: 'string', maxLength: 30 }, customerId: { type: 'string', maxLength: 128 }, deliveryDate: { type: 'string', minLength: 10, maxLength: 10 }, idempotencyKey: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9._:-]{8,128}$' }, confirmed: { type: 'boolean' } } } },
];

// MCP publishes JSON Schema (2020-12), where exclusiveMinimum is numeric.
// OpenAPI 3.0.3 uses the older boolean form, so translate only in that output.
function toOpenApi30Schema(schema) {
  const converted = { ...schema };

  if (typeof converted.exclusiveMinimum === 'number') {
    converted.minimum = converted.exclusiveMinimum;
    converted.exclusiveMinimum = true;
  }
  if (typeof converted.exclusiveMaximum === 'number') {
    converted.maximum = converted.exclusiveMaximum;
    converted.exclusiveMaximum = true;
  }
  if (converted.properties && typeof converted.properties === 'object') {
    converted.properties = Object.fromEntries(
      Object.entries(converted.properties).map(([key, value]) => [key, toOpenApi30Schema(value)])
    );
  }
  if (converted.items && typeof converted.items === 'object') {
    converted.items = toOpenApi30Schema(converted.items);
  }
  if (Array.isArray(converted.anyOf)) {
    converted.anyOf = converted.anyOf.map((entry) => toOpenApi30Schema(entry));
  }

  return converted;
}

const OPENAPI_SCHEMA_CACHE = new Map();
const MAX_OPENAPI_SCHEMA_CACHE_ENTRIES = 128;

function getOpenApiScopeCacheKey(allowedScopes) {
  if (!allowedScopes) return '__ALL__';
  if (Array.isArray(allowedScopes)) {
    if (allowedScopes.includes('*')) return '__ALL__';
    return JSON.stringify([...new Set(allowedScopes)].sort());
  }
  if (typeof allowedScopes === 'string') {
    return allowedScopes.includes('*') ? '__ALL__' : JSON.stringify([allowedScopes]);
  }
  return '__ALL__';
}

/**
 * Gera a especificação OpenAPI 3.0.3 dinâmica.
 * @param {string} baseUrl - URL base da Cloud Function
 * @param {string[]} [allowedScopes] - Se informado, filtra apenas as ferramentas autorizadas para a chave
 */
function buildOpenApiSchema(baseUrl, allowedScopes = null) {
  const cacheKey = `${String(baseUrl ?? '')}::${getOpenApiScopeCacheKey(allowedScopes)}`;
  if (OPENAPI_SCHEMA_CACHE.has(cacheKey)) {
    return OPENAPI_SCHEMA_CACHE.get(cacheKey);
  }

  const paths = {};

  // Filtra as ferramentas se houver lista de escopos permitidos
  const filteredTools = TOOLS_METADATA.filter((tool) => {
    if (!allowedScopes) return true;
    if (allowedScopes.includes('*')) return true;
    if (Array.isArray(tool.requiredScopes) && tool.requiredScopes.length > 0) {
      return tool.requiredScopes.every((scope) => allowedScopes.includes(scope));
    }
    const acceptedScopes = getAcceptedToolScopes(tool.name);
    if (acceptedScopes.length > 0) {
      return acceptedScopes.some((scope) => allowedScopes.includes(scope));
    }
    return allowedScopes.includes(tool.scope);
  });

  filteredTools.forEach((tool) => {
    const acceptedScopes = getAcceptedToolScopes(tool.name);
    const scopeLabel = Array.isArray(tool.requiredScopes) && tool.requiredScopes.length > 0
      ? tool.requiredScopes.join(' + ')
      : (acceptedScopes.length > 1 ? acceptedScopes.join(' ou ') : (acceptedScopes[0] || tool.scope));

    paths[`/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.summary,
        description: `${tool.description} (Escopo necessário: ${scopeLabel})`,
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: Boolean(tool.requestBody && Array.isArray(tool.requestBody.required) && tool.requestBody.required.length > 0),
          content: {
            'application/json': {
              schema: toOpenApi30Schema({ ...tool.requestBody, additionalProperties: false }),
              ...(tool.requestBodyExample ? { example: tool.requestBodyExample } : {}),
            },
          },
        },
        responses: {
          '200': {
            description: 'Operação executada com sucesso.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean' },
                    tool: { type: 'string' },
                    timestamp: { type: 'string' },
                    summary: { type: 'string', description: 'Resumo amigável em linguagem natural pronto para exibir ao usuário sem jargões técnicos.' },
                    data: { type: 'object' },
                  },
                },
              },
            },
          },
          '400': {
            description: 'Parâmetros inválidos.',
          },
          '401': {
            description: 'Não autenticado ou chave inválida.',
          },
          '403': {
            description: 'Permissão negada para esta ferramenta ou chave desativada.',
          },
          '429': {
            description: 'Limite de requisições excedido.',
          },
          '500': {
            description: 'Erro interno ao processar operação.',
          },
        },
      },
    };
  });

  const schema = {
    openapi: '3.0.3',
    info: {
      title: 'Luisices - Copiloto de Ateliê (ChatGPT & MCP Tools)',
      description: 'API de ferramentas de negócio para consulta de pedidos, clientes, precificação e orçamentos do ateliê Luisices. DIRETRIZES DE COMUNICAÇÃO: Responda sempre em tom profissional, acolhedor e comercial de ateliê de papelaria afetiva, sem citar nomes técnicos de funções, chaves JSON, IDs internos ou status em inglês. Priorize o campo "summary" retornado em cada resposta para formular sua mensagem ao usuário de maneira fluida e amigável.',
      version: '1.0.0',
    },
    servers: [
      {
        url: baseUrl,
        description: 'Servidor de Ferramentas Luisices',
      },
    ],
    security: [
      {
        bearerAuth: [],
      },
    ],
    paths,
    components: {
      schemas: {},
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'API Key (lui_...)',
          description: 'Chave de acesso gerada no painel de configurações do Luisices (lui_dev_... ou lui_live_...).',
        },
      },
    },
  };

  if (OPENAPI_SCHEMA_CACHE.size >= MAX_OPENAPI_SCHEMA_CACHE_ENTRIES) {
    OPENAPI_SCHEMA_CACHE.clear();
  }
  OPENAPI_SCHEMA_CACHE.set(cacheKey, schema);

  return schema;
}

module.exports = {
  TOOLS_METADATA,
  buildOpenApiSchema,
};
