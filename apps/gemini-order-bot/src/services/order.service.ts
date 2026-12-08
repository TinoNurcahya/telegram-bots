import type { Api } from 'grammy';
import { InlineKeyboard } from 'grammy';
import type { BotConfig } from '../config/env.js';
import type { IStoreRepository } from '../repositories/store.repository.js';
import type { FormFieldKey, OrderRecord, OrderStatus, ProductRecord } from '../types/index.js';
import {
  escapeHtml,
  formatDateWib,
  formatOrderStatus,
  formatRupiah,
  formatStepPrompt,
  generateOrderId,
  getFieldDefinition,
  getFieldIcon,
} from '../utils/format.js';
import type { CryptoService } from './crypto.service.js';
import type { IPaymentProvider } from './payment/payment.interface.js';

export interface BuyerIdentity {
  id: number;
  username?: string;
  firstName?: string;
}

export type OrderNotifyApi = Pick<Api, 'sendMessage'> & {
  sendPhoto?: Api['sendPhoto'];
};

export function buildAdminOrderKeyboard(
  orderId: string,
  isStaticQris = false,
  status?: OrderStatus
): InlineKeyboard | undefined {
  if (status === 'COMPLETED' || status === 'CANCELLED') {
    return undefined;
  }

  const kb = new InlineKeyboard();
  const isAlreadyProcessing = status === 'PROCESSING' || status === 'AWAITING_RESUBMIT';

  if (isAlreadyProcessing) {
    kb.add({
      text: '✅ Selesai',
      callback_data: `adm:ord:done:${orderId}`,
      style: 'success',
    });
  } else {
    kb.add({
      text: isStaticQris ? '⚙️ Proses (Verifikasi Lunas)' : '⚙️ Proses',
      callback_data: `adm:ord:proc:${orderId}`,
      style: 'primary',
    });
  }

  kb.row()
    .add({
      text: '🔁 Minta Data Ulang',
      callback_data: `adm:ord:resub:${orderId}`,
      style: 'primary',
    })
    .row()
    .add({
      text: '❌ Batalkan',
      callback_data: `adm:ord:cancel:${orderId}`,
      style: 'danger',
    });

  if (isStaticQris) {
    kb.add({
      text: '🚫 Blokir User',
      callback_data: `adm:ord:block:${orderId}`,
      style: 'danger',
    });
  }
  return kb;
}

export function buildFormStepKeyboard(
  fieldKey: FormFieldKey,
  orderId: string
): InlineKeyboard | undefined {
  const def = getFieldDefinition(fieldKey);
  if (!def.skippable) return undefined;
  return new InlineKeyboard().add({
    text: '⏭️ Lewati Langkah Ini',
    callback_data: `form:skip:${orderId}`,
    style: 'primary',
  });
}

/**
 * Picks a random unique code (1..99) such that (basePrice + code) does not collide
 * with any currently active pending/unverified order amount.
 */
export function allocateUniqueAmount(basePrice: number, activeAmounts: number[]): number {
  const taken = new Set(activeAmounts.map((a) => Math.round(a)));
  const maxCode = 99;
  const start = Math.floor(Math.random() * maxCode) + 1;

  for (let offset = 0; offset < maxCode; offset++) {
    const code = ((start - 1 + offset) % maxCode) + 1;
    const candidate = Math.round(basePrice) + code;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  return Math.round(basePrice) + start;
}

export class OrderService {
  constructor(
    private readonly repo: IStoreRepository,
    private readonly paymentProvider: IPaymentProvider,
    private readonly cryptoService: CryptoService,
    private readonly config: BotConfig
  ) {}

  public async createOrderWithQris(
    buyer: BuyerIdentity,
    product: ProductRecord
  ): Promise<OrderRecord> {
    let orderId = generateOrderId();
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!(await this.repo.getOrderById(orderId))) break;
      orderId = generateOrderId();
    }

    let finalAmount = Math.round(product.price);
    if (this.paymentProvider.name === 'static_qris' && this.config.staticQrisUseUniqueCode) {
      const activeAmounts = await this.repo.getActivePendingAmounts();
      finalAmount = allocateUniqueAmount(product.price, activeAmounts);
    }

    const qris = await this.paymentProvider.createQris({
      orderId,
      amount: finalAmount,
      productName: product.name,
      customerName: buyer.firstName || buyer.username || `User ${buyer.id}`,
      expiryMinutes: this.config.qrisExpiryMinutes,
    });

    return this.repo.createOrder({
      orderId,
      userId: buyer.id,
      username: buyer.username || '',
      firstName: buyer.firstName || 'User',
      productId: product.id,
      productName: product.name,
      amount: finalAmount,
      paymentProvider: qris.provider,
      paymentRef: qris.paymentRef,
      qrString: qris.qrString,
      qrUrl: qris.qrUrl,
      paymentExpiresAt: qris.expiresAt,
    });
  }

  /**
   * Used in static_qris mode: buyer uploads payment proof screenshot ->
   * immediately advances to step-by-step credential form WITHOUT waiting for Admin approval.
   * Admin verifies bank mutation once together with the submitted credentials.
   */
  public async handleProofUploaded(
    orderId: string,
    proofFileId: string,
    api: OrderNotifyApi
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }> {
    const existing = await this.repo.getOrderById(orderId);
    if (!existing) {
      return { transitioned: false, order: null };
    }

    const product = await this.repo.getProductById(existing.productId);
    const requiredFields: FormFieldKey[] = product?.requiredFields ?? ['email', 'password', '2fa'];
    const needsForm = requiredFields.length > 0;

    const { transitioned, order } = await this.repo.markOrderProofSubmittedIfPending(
      orderId,
      proofFileId,
      needsForm ? 'PAID_AWAITING_DATA' : 'PENDING_VERIFICATION'
    );

    if (!transitioned || !order) {
      return { transitioned: false, order };
    }

    if (needsForm) {
      await this.startUserFormSession(
        order,
        requiredFields,
        api,
        '📸 <b>Bukti Transfer Diterima!</b>'
      );
    } else {
      await this.deliverOrderToAdmin(order, {}, api);
      await api
        .sendMessage(
          order.userId,
          [
            '📸 <b>Bukti Transfer & Pesanan Diterima!</b>',
            '',
            `🆔 Order: <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk: <b>${escapeHtml(order.productName)}</b>`,
            `💰 Nominal: <b>${formatRupiah(order.amount)}</b>`,
            '',
            '📨 Bukti pembayaran Anda telah diteruskan ke Admin untuk verifikasi mutasi & pemrosesan. Kami akan mengabari begitu pesanan selesai!',
          ].join('\n'),
          { parse_mode: 'HTML' }
        )
        .catch(() => {});
    }

    return { transitioned: true, order };
  }

  /**
   * Idempotent handler called when a gateway QRIS payment is confirmed (via webhook or manual status check).
   * Handles both normal flow AND late payments arriving while Emergency Stop is active.
   */
  public async handlePaymentConfirmed(
    orderId: string,
    api: OrderNotifyApi
  ): Promise<{ transitioned: boolean; order: OrderRecord | null }> {
    const existing = await this.repo.getOrderById(orderId);
    if (!existing) {
      return { transitioned: false, order: null };
    }

    const product = await this.repo.getProductById(existing.productId);
    const requiredFields: FormFieldKey[] = product?.requiredFields ?? ['email', 'password', '2fa'];
    const needsForm = requiredFields.length > 0;

    const { transitioned, order } = await this.repo.markOrderPaidIfPending(
      orderId,
      needsForm ? 'PAID_AWAITING_DATA' : 'SUBMITTED'
    );

    if (!transitioned || !order) {
      return { transitioned: false, order };
    }

    const settings = await this.repo.getSettings();
    const isEmergencyStopped = this.config.emergencyStopEnv || settings.emergencyStop;

    if (isEmergencyStopped) {
      if (this.config.adminId > 0) {
        const alertText = [
          '🚨 <b>PEMBAYARAN MASUK SAAT STOP DARURAT</b>',
          '',
          `🆔 Order: <code>${escapeHtml(order.orderId)}</code>`,
          `📦 Produk: <b>${escapeHtml(order.productName)}</b>`,
          `💰 Nominal: <b>${formatRupiah(order.amount)}</b>`,
          `👤 Pembeli: ${escapeHtml(order.firstName)} ${order.username ? `(@${escapeHtml(order.username)})` : ''} [<code>${order.userId}</code>]`,
          `📌 Status: ${formatOrderStatus(order.status)}`,
          '',
          '<i>Pembayaran terlanjur masuk saat bot dalam mode maintenance. Silakan tindak lanjuti atau aktifkan kembali bot lewat /admin.</i>',
        ].join('\n');

        const sent = await api
          .sendMessage(this.config.adminId, alertText, {
            parse_mode: 'HTML',
            reply_markup: buildAdminOrderKeyboard(order.orderId, order.paymentProvider === 'static_qris'),
          })
          .catch(() => null);

        if (sent) {
          await this.repo.setOrderAdminMessageId(order.orderId, sent.message_id);
        }
      }

      await api
        .sendMessage(
          order.userId,
          [
            '✅ <b>Pembayaran Anda Sudah Diterima!</b>',
            `🆔 Order: <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk: <b>${escapeHtml(order.productName)}</b>`,
            '',
            '⚠️ Saat ini bot sedang dalam <b>maintenance sementara</b>. Tenang, pembayaran Anda sudah aman tercatat di sistem dan admin telah diberi notifikasi.',
            'Setelah maintenance selesai, Anda bisa melanjutkan pengisian data atau admin akan segera menghubungi Anda.',
          ].join('\n'),
          { parse_mode: 'HTML' }
        )
        .catch(() => {});

      return { transitioned: true, order };
    }

    if (needsForm) {
      await this.startUserFormSession(order, requiredFields, api);
    } else {
      await this.deliverOrderToAdmin(order, {}, api);
      await api
        .sendMessage(
          order.userId,
          [
            '✅ <b>Pembayaran Berhasil Dikonfirmasi!</b>',
            '',
            `🆔 Order: <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk: <b>${escapeHtml(order.productName)}</b>`,
            `💰 Total: <b>${formatRupiah(order.amount)}</b>`,
            '',
            '📨 Pesanan Anda sudah langsung diteruskan ke Admin untuk diproses. Kami akan mengirimkan notifikasi begitu pesanan selesai!',
          ].join('\n'),
          { parse_mode: 'HTML' }
        )
        .catch(() => {});
    }

    return { transitioned: true, order };
  }

  public async startUserFormSession(
    order: OrderRecord,
    fields: FormFieldKey[],
    api: OrderNotifyApi,
    headerLine = '✅ <b>Pembayaran QRIS Berhasil Dikonfirmasi!</b>'
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const encryptedPayload = this.cryptoService.encryptJson({});

    await this.repo.saveUserSession({
      telegramId: order.userId,
      mode: 'ORDER_FORM',
      orderId: order.orderId,
      fields,
      stepIndex: 0,
      encryptedPayload,
      expiresAt,
    });

    const firstField = fields[0];

    await api
      .sendMessage(
        order.userId,
        [
          headerLine,
          '',
          `📦 Paket: <b>${escapeHtml(order.productName)}</b>`,
          `📋 Order: <code>${escapeHtml(order.orderId)}</code>`,
          '',
          formatStepPrompt(firstField, 1, fields.length),
        ].join('\n'),
        {
          parse_mode: 'HTML',
          reply_markup: buildFormStepKeyboard(firstField, order.orderId),
        }
      )
      .catch(() => {});
  }

  /**
   * Atomically claims an awaiting order, hard-deletes the temporary encrypted session,
   * and forwards decrypted credentials (plus payment proof photo for static_qris) to Admin.
   * Safe against rapid double-taps in Vercel Serverless.
   */
  public async submitConfirmedOrderForm(
    order: OrderRecord,
    credentials: Record<string, string>,
    api: OrderNotifyApi
  ): Promise<{ delivered: boolean; order: OrderRecord | null }> {
    const isStaticQris = order.paymentProvider === 'static_qris';
    const isResubmission = order.status === 'AWAITING_RESUBMIT';
    const nextStatus: 'PENDING_VERIFICATION' | 'SUBMITTED' | 'PROCESSING' =
      isStaticQris && !order.paidAt
        ? 'PENDING_VERIFICATION'
        : isResubmission && order.paidAt
          ? 'PROCESSING'
          : 'SUBMITTED';

    const { claimed, order: claimedOrder } = await this.repo.claimOrderSubmissionIfAwaiting(
      order.orderId,
      nextStatus
    );

    if (!claimed || !claimedOrder) {
      return { delivered: false, order: claimedOrder };
    }

    // HARD DELETE transient encrypted draft immediately after atomic claim
    await this.repo.deleteUserSession(order.userId);
    if (credentials.email) {
      await this.repo.setOrderAccountEmail(order.orderId, credentials.email);
      claimedOrder.accountEmail = credentials.email;
    }
    const adminMsgId = await this.sendOrderCardToAdmin(claimedOrder, credentials, api, isResubmission);
    if (adminMsgId !== null) claimedOrder.adminMessageId = adminMsgId;
    return { delivered: true, order: claimedOrder };
  }

  /**
   * Forwards decrypted credentials (and payment proof photo for static_qris) to Admin's private chat,
   * updates order status, and HARD-DELETES the temporary encrypted user session (Zero-Retention Guarantee).
   */
  public async deliverOrderToAdmin(
    order: OrderRecord,
    credentials: Record<string, string>,
    api: OrderNotifyApi
  ): Promise<OrderRecord | null> {
    const isStaticQris = order.paymentProvider === 'static_qris';
    const isResubmission = order.status === 'AWAITING_RESUBMIT';
    const nextStatus: OrderStatus =
      isStaticQris && !order.paidAt
        ? 'PENDING_VERIFICATION'
        : isResubmission && order.paidAt
          ? 'PROCESSING'
          : 'SUBMITTED';

    const updated = await this.repo.updateOrderStatus(order.orderId, nextStatus);
    await this.repo.deleteUserSession(order.userId);
    if (credentials.email) {
      await this.repo.setOrderAccountEmail(order.orderId, credentials.email);
      if (updated) updated.accountEmail = credentials.email;
    }
    const adminMsgId = await this.sendOrderCardToAdmin(updated || order, credentials, api, isResubmission);
    if (updated && adminMsgId !== null) updated.adminMessageId = adminMsgId;
    return updated;
  }

  private async sendOrderCardToAdmin(
    order: OrderRecord,
    credentials: Record<string, string>,
    api: OrderNotifyApi,
    isResubmission: boolean
  ): Promise<number | null> {
    const isStaticQris = order.paymentProvider === 'static_qris';
    const needsMutationCheck = isStaticQris && !order.paidAt;

    const header = isResubmission
      ? '🔁 <b>DATA ULANG (FORM LENGKAP) DARI PEMBELI</b>'
      : needsMutationCheck
        ? '🔔 <b>PESANAN BARU — PERLU VERIFIKASI MUTASI</b>'
        : '🔔 <b>PESANAN BARU MASUK</b>';

    const lines = [header, '━━━━━━━━━━━━━━━━━━━━━━'];

    if (needsMutationCheck) {
      lines.push(
        `⚠️ <b>CEK MUTASI ${formatRupiah(order.amount)} DI HP SEBELUM PROSES!</b>`,
        '━━━━━━━━━━━━━━━━━━━━━━'
      );
    }

    lines.push(
      `🆔 Order ID : <code>${escapeHtml(order.orderId)}</code>`,
      `📦 Produk   : <b>${escapeHtml(order.productName)}</b>`,
      `💰 Nominal  : <b>${formatRupiah(order.amount)}</b>${isStaticQris ? '' : ` (Lunas via ${escapeHtml(order.paymentProvider.toUpperCase())})`}`,
      `🕒 Waktu    : ${formatDateWib(order.paidAt || order.createdAt)}`,
      `👤 Pembeli  : ${escapeHtml(order.firstName)}${order.username ? ` (@${escapeHtml(order.username)})` : ''}`,
      `🪪 User ID  : <code>${order.userId}</code>`,
      '━━━━━━━━━━━━━━━━━━━━━━'
    );

    const entries = Object.entries(credentials);
    if (entries.length > 0) {
      lines.push('🔐 <b>DATA AKUN PEMBELI</b> <i>(tap untuk copy)</i>:');
      for (const [key, val] of entries) {
        const fieldKey = key as FormFieldKey;
        const def = getFieldDefinition(fieldKey);
        const icon = getFieldIcon(fieldKey);
        const label = def?.label || key;
        const display = val ? `<code>${escapeHtml(val)}</code>` : '<i>(dilewati / kosong)</i>';
        lines.push(`${icon} <b>${escapeHtml(label)}:</b> ${display}`);
      }
      lines.push('━━━━━━━━━━━━━━━━━━━━━━');
    } else {
      lines.push('<i>ℹ️ Produk ini tidak membutuhkan kredensial akun pembeli.</i>');
    }

    if (this.config.adminId > 0) {
      if (isStaticQris && !isResubmission && order.proofFileId && api.sendPhoto) {
        await api
          .sendPhoto(this.config.adminId, order.proofFileId, {
            caption: `🧾 <b>Bukti Transfer</b> — Order <code>${escapeHtml(order.orderId)}</code>\n💰 Cek mutasi masuk: <b>${formatRupiah(order.amount)}</b>`,
            parse_mode: 'HTML',
          })
          .catch(() => {});
      }

      const sent = await api.sendMessage(this.config.adminId, lines.join('\n'), {
        parse_mode: 'HTML',
        reply_markup: buildAdminOrderKeyboard(order.orderId, isStaticQris, order.status),
      });
      await this.repo.setOrderAdminMessageId(order.orderId, sent.message_id);
      return sent.message_id;
    }
    return null;
  }

  /**
   * Forwards resubmitted free-text reply from buyer to Admin without requiring re-payment,
   * preserving accurate revenue status (does NOT mark paidAt if static_qris is still unverified).
   */
  public async deliverResubmissionToAdmin(
    order: OrderRecord,
    buyerReply: string,
    api: OrderNotifyApi
  ): Promise<OrderRecord | null> {
    const isStaticQris = order.paymentProvider === 'static_qris';
    const nextStatus: 'PENDING_VERIFICATION' | 'PROCESSING' =
      isStaticQris && !order.paidAt ? 'PENDING_VERIFICATION' : 'PROCESSING';

    const updated = await this.repo.updateOrderStatus(order.orderId, nextStatus);
    await this.repo.deleteUserSession(order.userId);

    if (this.config.adminId > 0) {
      const text = [
        '🔁 <b>BALASAN DATA ULANG DARI PEMBELI</b>',
        '━━━━━━━━━━━━━━━━━━━━━━',
        ...(isStaticQris && !order.paidAt
          ? [`⚠️ <b>BELUM DIVERIFIKASI — CEK MUTASI ${formatRupiah(order.amount)} SEBELUM PROSES!</b>`, '━━━━━━━━━━━━━━━━━━━━━━']
          : []),
        `🆔 Order ID : <code>${escapeHtml(order.orderId)}</code>`,
        `📦 Produk   : <b>${escapeHtml(order.productName)}</b>`,
        `👤 Pembeli  : ${escapeHtml(order.firstName)}${order.username ? ` (@${escapeHtml(order.username)})` : ''} [<code>${order.userId}</code>]`,
        '━━━━━━━━━━━━━━━━━━━━━━',
        '🔐 <b>Balasan Pembeli</b> <i>(tap untuk copy)</i>:',
        `<code>${escapeHtml(buyerReply)}</code>`,
        '━━━━━━━━━━━━━━━━━━━━━━',
      ].join('\n');

      const sent = await api.sendMessage(this.config.adminId, text, {
        parse_mode: 'HTML',
        reply_markup: buildAdminOrderKeyboard(order.orderId, isStaticQris, nextStatus),
      });
      await this.repo.setOrderAdminMessageId(order.orderId, sent.message_id);
    }

    return updated;
  }
}
