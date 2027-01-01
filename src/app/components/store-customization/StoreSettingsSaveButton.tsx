import { CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '../ui/button';

interface StoreSettingsSaveButtonProps {
  saving: boolean;
  uploadingBanner: boolean;
  onClick: () => void;
  label: string;
  savingLabel: string;
  size?: React.ComponentProps<typeof Button>['size'];
  className?: string;
}

export function StoreSettingsSaveButton({
  saving,
  uploadingBanner,
  onClick,
  label,
  savingLabel,
  size = 'default',
  className,
}: StoreSettingsSaveButtonProps) {
  return (
    <Button onClick={onClick} disabled={saving || uploadingBanner} size={size} className={className}>
      {saving ? (
        <>
          <Loader2 className="size-4 animate-spin" />
          {savingLabel}
        </>
      ) : (
        <>
          <CheckCircle2 className="size-4" />
          {label}
        </>
      )}
    </Button>
  );
}
