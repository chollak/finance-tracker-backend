import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { forgetCachedResponses } from '@/shared/api';
import { ROUTES } from '@/shared/lib/constants/routes';
import { offlineStorage, useOutboxStore } from '@/shared/lib/offline';
import { showUndoToast, useUndoToastStore } from '@/shared/lib/undo';
import { deleteMyData } from '../api/deleteMyDataApi';
import { DELETE_MY_DATA } from './deleteMyData';

/**
 * «Удалить всё» (#773): the server deletes everything of the person; then the device forgets what it kept of them —
 * the saved answers, the records waiting to be sent — and the app starts again from Home, which is the first launch now.
 * A failure changes nothing and says so.
 */
export function useDeleteMyData(): { remove: () => void; pending: boolean } {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);

  const remove = () => {
    if (pending) return;
    setPending(true);
    deleteMyData()
      .then(async () => {
        const waiting = useOutboxStore.getState().entries.map((row) => row.clientId);
        useOutboxStore.setState({ entries: [] });
        await offlineStorage().deleteOutbox(waiting);
        await forgetCachedResponses();
        useUndoToastStore.getState().clear();
        queryClient.clear();
        navigate(ROUTES.HOME, { replace: true });
      })
      .catch(() => {
        showUndoToast({ kind: 'info', ...DELETE_MY_DATA.failed });
      })
      .finally(() => setPending(false));
  };

  return { remove, pending };
}
