import { apiClient } from '@/shared/api';
import { API_ENDPOINTS } from '@/shared/lib/constants/routes';

/** DELETE /api/me/data (#773): everything the server keeps of the signed-in person. */
export async function deleteMyData(): Promise<void> {
  await apiClient.delete(API_ENDPOINTS.MY_DATA);
}
