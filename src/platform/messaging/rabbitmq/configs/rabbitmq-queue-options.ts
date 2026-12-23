export const EDIT_JOBS_QUEUE = 'visual.edit-jobs'
const PARKING_EXCHANGE = 'visual.dlx'
export const UNKNOWN_MESSAGE = 'unknown'

export const RabbitMQQueueOptions = {
  arguments: {
    'x-dead-letter-exchange': PARKING_EXCHANGE,
    'x-dead-letter-strategy': 'at-least-once',
    'x-delivery-limit': 5,
    'x-queue-type': 'quorum',
  },
  autoDelete: false,
  durable: true,
} as const
