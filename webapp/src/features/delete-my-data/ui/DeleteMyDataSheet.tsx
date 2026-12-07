import { Button, Sheet } from '@/shared/ui/pastel';
import { DELETE_MY_DATA } from '../model/deleteMyData';
import { useDeleteMyData } from '../model/useDeleteMyData';

interface DeleteMyDataSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * «Удалить мои данные» (#773): the one deletion of «Пастель» that asks first — it cannot be undone with «Отменить»,
 * the server forgets the person. The bottom sheet says what goes, «Удалить всё» deletes, «Оставить» closes.
 */
export function DeleteMyDataSheet({ open, onOpenChange }: DeleteMyDataSheetProps) {
  const { remove, pending } = useDeleteMyData();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={DELETE_MY_DATA.title}>
      <p className="mx-1 text-[14px] font-medium leading-[1.5] text-ink">{DELETE_MY_DATA.text}</p>
      <Button inSheet onClick={remove} disabled={pending}>
        {DELETE_MY_DATA.confirm}
      </Button>
      <Button variant="text" className="self-center" onClick={() => onOpenChange(false)} disabled={pending}>
        {DELETE_MY_DATA.keep}
      </Button>
    </Sheet>
  );
}
