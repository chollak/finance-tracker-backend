import { apiClient } from '@/shared/api';
import { API_ENDPOINTS } from '@/shared/lib/constants/routes';

/** The server's answer to «Спросить Kapelka» (#788, as iOS roadmap №9): plain text and the day the facts were counted to. */
export interface AskAnswer {
  answer: string;
  asOf: string;
}

/** POST /api/ask {question}: the AI answers from the server's totals of the person's last six months. */
export async function askKapelka(question: string): Promise<AskAnswer> {
  const response = await apiClient.post<AskAnswer>(API_ENDPOINTS.ASK, { question }, { timeoutMs: ASK_TIMEOUT_MS });
  if (!response.data) throw { message: 'No answer', statusCode: 502 };
  return response.data;
}

/** The AI may think for a while; past this the question counts as unanswered and says so. */
const ASK_TIMEOUT_MS = 45_000;
