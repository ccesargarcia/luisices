import { useState } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { Button } from '../ui/button';
import { toast } from 'sonner';

interface SingleDeleteStoreProductDialogProps {
  open: boolean;
  productName?: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}

export function SingleDeleteStoreProductDialog({
  open,
  productName,
  onOpenChange,
  onConfirm,
}: SingleDeleteStoreProductDialogProps) {
  const [isDeleting, setIsDeleting] = useState(false);

  async function handleConfirm() {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      toast.error('Erro ao excluir produto. A confirmação foi mantida para tentar novamente.');
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && isDeleting) return;
        onOpenChange(nextOpen);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remover produto da vitrine?</AlertDialogTitle>
          <AlertDialogDescription className="text-xs">
            O produto <strong>{productName}</strong> deixará de ser exibido na lojinha online pública. Os pedidos anteriores não serão afetados.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>Cancelar</AlertDialogCancel>
          <Button
            variant="destructive"
            type="button"
            disabled={isDeleting}
            onClick={handleConfirm}
            className="min-h-[44px]"
          >
            {isDeleting ? 'Excluindo...' : 'Sim, remover'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
