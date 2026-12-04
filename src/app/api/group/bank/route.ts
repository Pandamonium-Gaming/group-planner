import { NextRequest } from 'next/server';
import {
  standaloneGuildBankMutationRequest,
  standaloneGuildBankReadRequest,
} from '@/server/groups/guild-bank-route';

export async function GET(request: NextRequest) {
  return standaloneGuildBankReadRequest(request);
}

export async function POST(request: NextRequest) {
  return standaloneGuildBankMutationRequest(request);
}
