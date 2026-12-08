import { useQuery } from '@tanstack/react-query';
import { useUserStore } from '@/entities/user';
import { transactionKeys } from '@/entities/transaction';
import { apiClient, type ApiSchema } from '@/shared/api';
import { API_ENDPOINTS } from '@/shared/lib/constants/routes';

/** A regular payment expected soon, as the server finds it (#789, the rule of iOS #719). */
export type SoonPayment = ApiSchema<'SoonPayment'>;

/** GET /api/regular-payments/soon: under the user's records' key, so a change of records reads it again. */
export function useSoonPayments() {
  const userId = useUserStore((state) => state.userId);
  const userType = useUserStore((state) => state.userType);

  return useQuery({
    queryKey: transactionKeys.soon(userId ?? ''),
    queryFn: async (): Promise<SoonPayment[]> => {
      const response = await apiClient.get<ApiSchema<'SoonPayments'>>(API_ENDPOINTS.REGULAR_SOON);
      return response.data?.items ?? [];
    },
    enabled: !!userId && userType === 'telegram',
  });
}
