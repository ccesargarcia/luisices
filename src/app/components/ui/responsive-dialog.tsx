"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  type DialogSize,
} from "./dialog";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "./drawer";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "./utils";
import { useModalHistory } from "../../utils/modalHistory";

interface ResponsiveDialogContextValue {
  isDesktop: boolean;
}

const ResponsiveDialogContext = React.createContext<ResponsiveDialogContextValue>({
  isDesktop: true,
});

export const useResponsiveDialog = () => React.useContext(ResponsiveDialogContext);

export interface ResponsiveDialogProps {
  children?: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  shouldScaleBackground?: boolean;
  dismissible?: boolean;
  /** Desativa a entrada de histórico quando a navegação proprietária já controla a abertura. */
  manageHistory?: boolean;
  /**
   * Mobile apenas (vaul): repassado ao `Drawer`. O padrão do vaul é
   * `true` — ele escuta o `visualViewport` e, com um campo focado,
   * escreve `height`/`bottom` inline na gaveta para acomodar o teclado.
   *
   * Superfícies que já acomodam o teclado pelo layout (a de tela cheia
   * do modal do pedido: `h-dvh` + meta `interactive-widget=
   * resizes-content`, que encolhe o próprio layout viewport) devem
   * passar `false`: o handler do vaul captura a altura da gaveta no
   * primeiro evento de resize — no meio da animação de abertura do
   * teclado — e a fixa em px inline, sobrescrevendo o `h-dvh` para
   * sempre; ao fechar o teclado, a folha fica presa naquela altura
   * parcial (defeito gravado em vídeo no dev, 2026-12-21). Sem o
   * reposicionamento, a geometria é 100% CSS e volta sozinha.
   * Ignorado no desktop (o Dialog do Radix não tem esse handler).
   */
  repositionInputs?: boolean;
}

/**
 * ResponsiveDialog
 * 
 * Componente unificado adaptativo:
 * - Desktop (>= 768px): Renderiza o Dialog tradicional centralizado (Radix UI)
 * - Mobile (< 768px): Renderiza o Drawer deslizante do fundo (Bottom Sheet via vaul)
 *   com gesto de arrastar para fechar (drag-to-dismiss) e pill handle.
 */
export function ResponsiveDialog({
  children,
  open,
  defaultOpen,
  onOpenChange,
  shouldScaleBackground,
  dismissible = true,
  repositionInputs,
  manageHistory = true,
}: ResponsiveDialogProps) {
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false);
  const isControlled = open !== undefined;
  const resolvedOpen = isControlled ? open : uncontrolledOpen;

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!isControlled) setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [isControlled, onOpenChange],
  );

  // O registro fica na raiz estável: trocar Dialog por Drawer ao cruzar o
  // breakpoint não remove e recria entradas no histórico do navegador.
  useModalHistory(manageHistory && Boolean(resolvedOpen), () => handleOpenChange(false));

  const contextValue = React.useMemo(() => ({ isDesktop }), [isDesktop]);

  return (
    <ResponsiveDialogContext.Provider value={contextValue}>
      {isDesktop ? (
        <Dialog open={resolvedOpen} onOpenChange={handleOpenChange} manageHistory={false}>
          {children}
        </Dialog>
      ) : (
        <Drawer
          open={resolvedOpen}
          onOpenChange={handleOpenChange}
          manageHistory={false}
          shouldScaleBackground={shouldScaleBackground}
          dismissible={dismissible}
          repositionInputs={repositionInputs}
        >
          {children}
        </Drawer>
      )}
    </ResponsiveDialogContext.Provider>
  );
}

export function ResponsiveDialogTrigger({
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  const { isDesktop } = useResponsiveDialog();
  if (isDesktop) {
    return <DialogTrigger {...props}>{children}</DialogTrigger>;
  }
  return <DrawerTrigger {...props}>{children}</DrawerTrigger>;
}

export function ResponsiveDialogClose({
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  const { isDesktop } = useResponsiveDialog();
  if (isDesktop) {
    return <DialogClose {...props}>{children}</DialogClose>;
  }
  return <DrawerClose {...props}>{children}</DrawerClose>;
}

export interface ResponsiveDialogContentProps
  extends React.ComponentProps<typeof DialogPrimitive.Content> {
  hideClose?: boolean;
  size?: DialogSize;
  noPadding?: boolean;
  /**
   * Mobile apenas: quando `true` (padrão), todo o conteúdo rola junto.
   * Com `false`, os filhos são renderizados numa coluna flex sem rolagem
   * própria, para composições com cabeçalho/rodapé fixos em que só uma
   * área interna rola (ex.: modal com abas).
   *
   * CUIDADO (2026-12-21): a composição com `false` coloca roladores
   * `overflow-y-auto` aninhados dentro da gaveta do vaul, e no Chrome
   * Android eles falharam de pintura durante a rolagem no modal de
   * detalhes do pedido (regiões pretas e elementos deslocados até a
   * rolagem parar; o DOM estava correto). Esse modal voltou ao fluxo
   * único padrão com cabeçalho/rodapé `sticky`. Não reutilize `false`
   * para superfícies longas/roláveis sem validar a pintura no aparelho.
   */
  scrollable?: boolean;
  /**
   * Mobile apenas: quando `true`, a gaveta ocupa a viewport inteira —
   * altura e largura cheias (`100dvh`), sem o recorte arredondado do
   * topo, sem a margem do vaul que deixava o painel visível atrás e sem
   * a alça da folha. É a experiência de tela cheia pedida para
   * superfícies de trabalho longas (ex.: ver/editar um pedido). Nasce
   * opt-in: só o diálogo que pedir usa; os demais seguem como folha
   * parcial de até `90dvh`. Ignorado no desktop, que mantém o diálogo
   * centralizado de sempre.
   *
   * A superfície cheia respeita as áreas seguras do aparelho nos quatro
   * lados (`env(safe-area-inset-*)`, via padding da própria superfície):
   * sem o recuo do topo, o cabeçalho `sticky` ficaria sob o notch/barra
   * de status no PWA instalado; sem o de baixo, o rodapé `sticky` ficaria
   * sob o indicador de início; sem os laterais, o conteúdo cortaria no
   * recorte de câmera em paisagem. Como o padding entra na altura cheia
   * (`box-sizing: border-box`), a superfície segue medindo exatamente a
   * viewport, o fundo dela pinta inclusive sob os recortes e cabeçalho,
   * conteúdo e rodapé — que vivem no contêiner rolável interno — herdam
   * os quatro recuos de uma vez. Os valores vêm das variáveis `env()` do
   * próprio sistema, sem detecção de aparelho: em aparelho sem recorte
   * valem `0` e nada muda.
   *
   * A variante de tela cheia também renderiza, no topo da superfície e
   * FORA do contêiner rolável, a faixa de arraste
   * (`data-slot="responsive-dialog-drag-strip"`): uma pill discreta —
   * mesmo elemento visual da barra superior do Copiloto — que é a zona
   * de onde o usuário puxa a gaveta para baixo para fechá-la. Ela
   * precisa viver fora do rolador: o vaul recusa o arraste iniciado
   * dentro de um ancestral rolável com `scrollTop ≠ 0` (a rolagem tem
   * prioridade), então uma faixa dentro do fluxo só funcionaria com o
   * conteúdo no topo. Como irmã do rolador, a faixa arrasta sempre,
   * com o conteúdo em qualquer posição; arrastar pouco devolve a
   * gaveta à tela cheia (snap do vaul) e arrastar além do limiar fecha
   * pelo canal normal (`onOpenChange`), o mesmo do botão Voltar.
   * Diálogos que usam esta variante devem passar
   * `repositionInputs={false}` na raiz (ver a prop na raiz).
   */
  fullScreenOnMobile?: boolean;
}

export const ResponsiveDialogContent = React.forwardRef<
  HTMLDivElement,
  ResponsiveDialogContentProps
>(({ className, children, size, hideClose, noPadding = false, scrollable = true, fullScreenOnMobile = false, ...props }, ref) => {
  const { isDesktop } = useResponsiveDialog();

  if (isDesktop) {
    return (
      <DialogContent
        ref={ref}
        size={size}
        hideClose={hideClose}
        noPadding={noPadding}
        className={className}
        {...props}
      >
        {children}
      </DialogContent>
    );
  }

  return (
    <DrawerContent
      ref={ref}
      hideHandle={fullScreenOnMobile}
      className={cn(
        "max-h-[90dvh] flex flex-col rounded-t-[1.5rem] p-0 outline-hidden",
        // Tela cheia no mobile: além das classes planas, é preciso vencer
        // as variantes `data-[vaul-drawer-direction=bottom]` do
        // DrawerContent (max-h de 80vh, margem do topo e raio), que têm
        // especificidade maior que as classes planas correspondentes.
        fullScreenOnMobile &&
          "h-dvh max-h-dvh rounded-none pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] data-[vaul-drawer-direction=bottom]:mt-0 data-[vaul-drawer-direction=bottom]:max-h-dvh data-[vaul-drawer-direction=bottom]:rounded-t-none",
        className
      )}
      {...props}
    >
      {fullScreenOnMobile && (
        <div
          aria-hidden="true"
          data-slot="responsive-dialog-drag-strip"
          className="flex shrink-0 justify-center py-2"
        >
          <div className="h-1 w-10 rounded-full bg-muted-foreground/40" />
        </div>
      )}
      {scrollable ? (
        <div className={cn(
          "flex-1 overflow-y-auto px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-2",
          noPadding && "p-0 pb-[env(safe-area-inset-bottom)]"
        )}>
          {children}
        </div>
      ) : (
        <div className={cn(
          "flex min-h-0 flex-1 flex-col overflow-hidden px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2",
          noPadding && "p-0 pb-[env(safe-area-inset-bottom)]"
        )}>
          {children}
        </div>
      )}
    </DrawerContent>
  );
});
ResponsiveDialogContent.displayName = "ResponsiveDialogContent";

export function ResponsiveDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const { isDesktop } = useResponsiveDialog();
  if (isDesktop) {
    return <DialogHeader className={className} {...props} />;
  }
  return (
    <DrawerHeader
      className={cn("text-left px-0 pt-1 pb-3 shrink-0", className)}
      {...props}
    />
  );
}

export function ResponsiveDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const { isDesktop } = useResponsiveDialog();
  if (isDesktop) {
    return <DialogFooter className={className} {...props} />;
  }
  return (
    <DrawerFooter
      className={cn("px-0 pt-3 pb-2 mt-auto shrink-0 flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

export function ResponsiveDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogTitle>) {
  const { isDesktop } = useResponsiveDialog();
  if (isDesktop) {
    return <DialogTitle className={className} {...props} />;
  }
  return (
    <DrawerTitle
      className={cn("text-lg font-bold text-foreground", className)}
      {...props}
    />
  );
}

export function ResponsiveDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogDescription>) {
  const { isDesktop } = useResponsiveDialog();
  if (isDesktop) {
    return <DialogDescription className={className} {...props} />;
  }
  return (
    <DrawerDescription
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}
