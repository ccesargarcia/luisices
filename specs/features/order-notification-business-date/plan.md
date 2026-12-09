# Plano — Datas civis nas notificações de pedidos

1. Confirmar o tipo persistido de `deliveryDate` nas Rules, serviços e validações: string `AAAA-MM-DD`.
2. Adicionar comparação de data civil baseada em `America/Sao_Paulo` e testes antes/depois da meia-noite.
3. Aplicar o helper à campainha de notificações e aos usos correlatos que convertiam data civil em instante UTC.
4. Rodar testes de datas e typecheck; aguardar os checks da PR.
5. Integrar em `develop` após revisão e seguir o fluxo normal de promoção. Não publicar diretamente em produção.

A causa e o código estão revisados; nenhum acesso direto a dados de clientes foi necessário.
