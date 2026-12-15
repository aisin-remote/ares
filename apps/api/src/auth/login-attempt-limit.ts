import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type Redis from 'ioredis';
import { RedisService } from '../queue/redis.service';

type Attempt = 'check' | 'fail' | 'reset';

const FAILED_ATTEMPT_LIMIT = 5;
const LOCK_DURATION_MS = 60_000;
const COUNT_IDLE_TIMEOUT_MS = 15 * 60_000;

// Cek dan perubahan penghitung harus atomik agar percobaan bersamaan
// tidak memperpanjang blokir atau menghapus blokir yang baru saja dimulai.
const UPDATE_ATTEMPTS = `
local key = KEYS[1]
local operation = ARGV[1]
local limit = tonumber(ARGV[2])
local lockMs = tonumber(ARGV[3])
local idleMs = tonumber(ARGV[4])

local failures = tonumber(redis.call('GET', key)) or 0
if failures >= limit then
  return math.max(1, redis.call('PTTL', key))
end

if operation == 'reset' then
  redis.call('DEL', key)
elseif operation == 'fail' then
  failures = failures + 1
  if failures == limit then
    redis.call('SET', key, failures, 'PX', lockMs)
    return lockMs
  end
  redis.call('SET', key, failures, 'PX', idleMs)
end
return 0
`;

@Injectable()
export class LoginAttemptLimit implements OnModuleDestroy {
  private readonly logger = new Logger(LoginAttemptLimit.name);
  private readonly client: Redis;

  constructor(redis: RedisService) {
    this.client = redis.client.duplicate({
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
      commandTimeout: 2000,
    });
    this.client.on('error', (error) => this.logger.warn(error.message));
  }

  async enforce(identity: number | string, attempt: Attempt): Promise<void> {
    const account =
      typeof identity === 'number'
        ? `user:${identity}`
        : `unknown:${createHash('sha256').update(identity).digest('base64url')}`;

    let remainingMs: number;
    try {
      remainingMs = Number(
        await this.client.eval(
          UPDATE_ATTEMPTS,
          1,
          `ares:auth:login-attempts:${account}`,
          attempt,
          FAILED_ATTEMPT_LIMIT,
          LOCK_DURATION_MS,
          COUNT_IDLE_TIMEOUT_MS,
        ),
      );
    } catch {
      throw new ServiceUnavailableException('Login sementara tidak tersedia. Coba lagi sebentar.');
    }

    if (remainingMs > 0) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'TooManyRequests',
          message: `NPK/email atau password salah ${FAILED_ATTEMPT_LIMIT} kali.`,
          retryAfterSeconds: Math.ceil(remainingMs / 1000),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  onModuleDestroy(): void {
    this.client.disconnect();
  }
}
