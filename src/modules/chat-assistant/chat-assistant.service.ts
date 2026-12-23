import { Injectable, Inject, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import axios from 'axios';
import { v7 as uuidv7 } from 'uuid';
import { ChatToolsService } from './chat-tools.service';
import { SendChatMessageDto } from './dto/send-chat-message.dto';
import {
  AssistantToolName,
  ChatAssistantResponse,
  ChatCartAction,
  ChatHistoryEntry,
  ChatOrderStatusCounts,
  ChatSuggestedProduct,
  ToolExecutionOutcome,
} from './interfaces/chat-assistant.interface';
import {
  CHAT_ASSISTANT_REPLIES,
  CHAT_GEMINI_TOOLS,
  CHAT_MAX_HISTORY_MESSAGES,
  CHAT_PENDING_CART_TTL_MS,
  CHAT_SESSION_TTL_MS,
  CHAT_SYSTEM_INSTRUCTION,
} from './constants/chat-assistant.constant';
import { SectionSanitizeUtil } from '../products/utils/section-sanitize.util';

@Injectable()
export class ChatAssistantService {
  private readonly logger = new Logger(ChatAssistantService.name);

  constructor(
    private readonly chatToolsService: ChatToolsService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  /**
   * Xử lý tin nhắn của khách hàng:
   * 1. Làm sạch đầu vào, kiểm tra chống Prompt Injection & chặn câu hỏi ngoài lề (Off-Topic Guardrail)
   * 2. Tải lịch sử hội thoại từ Redis Cache
   * 3. Gọi Gemini Function Calling (hoặc tự động chuyển sang bộ định tuyến nội bộ nếu chưa cấu hình Gemini API Key)
   * 4. Lưu lại lịch sử hội thoại mới và trả kết quả kèm danh sách thẻ sản phẩm (suggestedProducts)
   */
  async handleUserMessage(
    dto: SendChatMessageDto,
    currentUserId?: string,
  ): Promise<ChatAssistantResponse> {
    const sessionId = dto.sessionId?.trim() || `chat-${uuidv7()}`;
    const sanitizedMessage = SectionSanitizeUtil.sanitizeText(dto.message);

    // 1. Chặn sớm các câu lệnh cố tình tấn công Prompt Injection
    if (this.isPromptInjectionAttempt(sanitizedMessage)) {
      return {
        sessionId,
        reply: CHAT_ASSISTANT_REPLIES.PROMPT_INJECTION_BLOCKED,
        usedTool: null,
        suggestedProducts: [],
        referencedOrders: [],
        cartAction: null,
        timestamp: new Date().toISOString(),
      };
    }

    // 2. Giới hạn quyền truy cập dữ liệu nhạy cảm (RBAC & Confidential Data Guardrail):
    // Chặn các câu hỏi dò hỏi giá vốn (cost), giá nhập, doanh thu, lợi nhuận, ghi chú nội bộ Admin hoặc dữ liệu khách hàng khác
    if (this.isConfidentialBusinessQuery(sanitizedMessage)) {
      return {
        sessionId,
        reply: CHAT_ASSISTANT_REPLIES.CONFIDENTIAL_QUERY_BLOCKED,
        usedTool: null,
        suggestedProducts: [],
        referencedOrders: [],
        cartAction: null,
        timestamp: new Date().toISOString(),
      };
    }

    // 3. Chặn sớm các câu hỏi ngoài lề không liên quan đến việc mua bán sách & đơn hàng tại Bookstore
    if (this.isOffTopicQuery(sanitizedMessage)) {
      return {
        sessionId,
        reply: CHAT_ASSISTANT_REPLIES.OFF_TOPIC_BLOCKED,
        usedTool: null,
        suggestedProducts: [],
        referencedOrders: [],
        cartAction: null,
        timestamp: new Date().toISOString(),
      };
    }

    const history = await this.getSessionHistory(sessionId);

    // 3. Kiểm tra xem phiên chat hiện tại có giỏ hàng tạm (pendingCart) đang chờ khách xác nhận hay không
    const pendingCart = await this.getPendingCart(sessionId);
    if (pendingCart && pendingCart.items.length > 0) {
      if (this.isCartConfirmationMessage(sanitizedMessage)) {
        await this.clearPendingCart(sessionId);
        const confirmedAction: ChatCartAction = {
          status: 'CONFIRMED',
          items: pendingCart.items,
          totalAmount: pendingCart.totalAmount,
        };
        const itemSummary = pendingCart.items
          .map(
            (i) =>
              `**${i.name}** (Số lượng: **${i.amount}**, Thành tiền: **${i.totalPrice.toLocaleString('vi-VN')}đ**)`,
          )
          .join(', ');
        const confirmReply = `Đã chốt! Mình đã gửi yêu cầu thêm ${itemSummary} (Tổng cộng: **${pendingCart.totalAmount.toLocaleString('vi-VN')}đ**) vào giỏ hàng của bạn.`;

        await this.appendSessionHistory(
          sessionId,
          history,
          sanitizedMessage,
          confirmReply,
          {
            usedTool: 'confirmAddToCartTool',
            cartAction: confirmedAction,
          },
        );

        return {
          sessionId,
          reply: confirmReply,
          usedTool: 'confirmAddToCartTool',
          suggestedProducts: [],
          referencedOrders: [],
          cartAction: confirmedAction,
          timestamp: new Date().toISOString(),
        };
      }

      if (this.isCartCancellationMessage(sanitizedMessage)) {
        await this.clearPendingCart(sessionId);
        const cancelReply = CHAT_ASSISTANT_REPLIES.CART_CANCELLED;
        const cancelledAction: ChatCartAction = {
          status: 'CANCELLED',
          items: [],
          totalAmount: 0,
        };

        await this.appendSessionHistory(
          sessionId,
          history,
          sanitizedMessage,
          cancelReply,
          {
            cartAction: cancelledAction,
          },
        );

        return {
          sessionId,
          reply: cancelReply,
          usedTool: null,
          suggestedProducts: [],
          referencedOrders: [],
          cartAction: cancelledAction,
          timestamp: new Date().toISOString(),
        };
      }

      // Khách chuyển hướng sang yêu cầu khác mà không xác nhận -> dọn giỏ hàng tạm cũ để tránh chốt nhầm về sau
      await this.clearPendingCart(sessionId);
    }

    const [lastSuggestedProducts, pendingQuestion] = await Promise.all([
      this.getLastSuggestedProducts(sessionId),
      this.getPendingQuestion(sessionId),
    ]);

    let reply = '';
    let outcome: ToolExecutionOutcome | null = null;

    // 4. Tầng phản xạ nhanh (Social / Help / Cảm ơn / Tạm biệt / CSKH): xử lý tức thì không tốn Token AI
    const socialReply = this.tryHandleSocialAndHelpIntent(sanitizedMessage);
    if (socialReply) {
      reply = socialReply;
      await this.clearPendingQuestion(sessionId);
    }

    // 5. Nếu lượt trước vừa hỏi xin mã đơn và lượt này khách nhập mã (kể cả thiếu tiền tố ORD-)
    if (!reply && pendingQuestion === 'ORDER_CODE') {
      const followUpOrderCode = this.extractFollowUpOrderCode(sanitizedMessage);
      if (followUpOrderCode) {
        outcome = await this.chatToolsService.executeTrackOrder(
          { orderCode: followUpOrderCode },
          currentUserId,
        );
        reply = this.buildDeterministicReplyFromOutcome(outcome);
      }
    }

    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!reply && geminiApiKey) {
      // Ưu tiên 1: Sử dụng Google Gemini Flash với tính năng Function Calling (Tool Calling)
      const geminiResult = await this.runWithGeminiFunctionCalling(
        geminiApiKey,
        sanitizedMessage,
        history,
        currentUserId,
        lastSuggestedProducts,
      );
      if (geminiResult) {
        reply = geminiResult.reply;
        outcome = geminiResult.outcome;
      }
    }

    // Ưu tiên 2 (Fallback an toàn): Nếu không có GEMINI_API_KEY hoặc gọi API bên ngoài gặp sự cố,
    // sử dụng bộ phân tích ý định nội bộ (Local Intent Router)
    if (!reply) {
      const fallbackResult = await this.runWithLocalIntentRouter(
        sanitizedMessage,
        currentUserId,
        lastSuggestedProducts,
      );
      reply = fallbackResult.reply;
      outcome = fallbackResult.outcome;
    }

    // Cập nhật bộ nhớ ngắn hạn cho hội thoại đa lượt (giỏ hàng chờ, sách vừa gợi ý, câu hỏi đang chờ)
    if (
      outcome?.cartAction &&
      outcome.cartAction.status === 'AWAITING_CONFIRMATION' &&
      outcome.cartAction.items.length > 0
    ) {
      await this.cacheManager.set(
        this.buildPendingCartCacheKey(sessionId),
        outcome.cartAction,
        CHAT_PENDING_CART_TTL_MS,
      );
    }

    if (outcome?.suggestedProducts && outcome.suggestedProducts.length > 0) {
      await this.cacheManager.set(
        this.buildLastSuggestedCacheKey(sessionId),
        outcome.suggestedProducts,
        CHAT_SESSION_TTL_MS,
      );
    }

    if (
      outcome?.toolName === 'trackOrderTool' &&
      !currentUserId &&
      (!outcome.referencedOrders || outcome.referencedOrders.length === 0)
    ) {
      await this.cacheManager.set(
        this.buildPendingQuestionCacheKey(sessionId),
        'ORDER_CODE',
        5 * 60 * 1000,
      );
    } else if (!socialReply) {
      await this.clearPendingQuestion(sessionId);
    }

    const nowIso = await this.appendSessionHistory(
      sessionId,
      history,
      sanitizedMessage,
      reply,
      {
        usedTool: outcome?.toolName || null,
        suggestedProducts: outcome?.suggestedProducts || [],
        referencedOrders: outcome?.referencedOrders || [],
        orderStatusCounts: outcome?.orderStatusCounts || null,
        appliedOrderStatusFilter: outcome?.appliedOrderStatusFilter || null,
        cartAction: outcome?.cartAction || null,
      },
    );

    return {
      sessionId,
      reply,
      usedTool: outcome?.toolName || null,
      suggestedProducts: outcome?.suggestedProducts || [],
      referencedOrders: outcome?.referencedOrders || [],
      orderStatusCounts: outcome?.orderStatusCounts || null,
      appliedOrderStatusFilter: outcome?.appliedOrderStatusFilter || null,
      cartAction: outcome?.cartAction || null,
      timestamp: nowIso,
    };
  }

  /**
   * Lấy lịch sử trò chuyện của một phiên (sessionId) từ Redis Cache
   * (Có kiểm tra định dạng sessionId để chống tấn công Redis Key Injection)
   */
  async getSessionHistory(sessionId: string): Promise<ChatHistoryEntry[]> {
    if (!this.isValidSessionId(sessionId)) return [];
    const cached = await this.cacheManager.get<ChatHistoryEntry[]>(
      this.buildSessionCacheKey(sessionId),
    );
    return Array.isArray(cached) ? cached : [];
  }

  /**
   * Xóa lịch sử trò chuyện, giỏ hàng tạm và ngữ cảnh của một phiên (làm mới cuộc hội thoại)
   */
  async clearSessionHistory(sessionId: string): Promise<{ cleared: boolean }> {
    if (!this.isValidSessionId(sessionId)) return { cleared: false };
    await Promise.all([
      this.cacheManager.del(this.buildSessionCacheKey(sessionId)),
      this.cacheManager.del(this.buildPendingCartCacheKey(sessionId)),
      this.cacheManager.del(this.buildLastSuggestedCacheKey(sessionId)),
      this.cacheManager.del(this.buildPendingQuestionCacheKey(sessionId)),
    ]);
    return { cleared: true };
  }

  // ===========================================================================
  // TẦNG 1: TÍCH HỢP GOOGLE GEMINI FUNCTION CALLING (TOOL CALLING)
  // ===========================================================================

  private async runWithGeminiFunctionCalling(
    apiKey: string,
    userMessage: string,
    history: ChatHistoryEntry[],
    currentUserId?: string,
    lastSuggestedProducts: ChatSuggestedProduct[] = [],
  ): Promise<{ reply: string; outcome: ToolExecutionOutcome | null } | null> {
    const primaryModel = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const fallbackModel =
      process.env.GEMINI_FALLBACK_MODEL || 'gemini-2.5-flash-lite';
    const candidateModels = Array.from(new Set([primaryModel, fallbackModel]));

    // Bổ sung ngữ cảnh trạng thái đăng nhập & danh sách sách vừa gợi ý để AI hiểu "cuốn đầu tiên", "cuốn thứ 2"
    const dynamicContextLines = [
      `Trạng thái khách hàng: ${currentUserId ? 'ĐÃ ĐĂNG NHẬP' : 'CHƯA ĐĂNG NHẬP'}.`,
    ];
    if (lastSuggestedProducts.length > 0) {
      const listStr = lastSuggestedProducts
        .map((p, idx) => `${idx + 1}. "${p.name}" (slug: ${p.slug})`)
        .join('; ');
      dynamicContextLines.push(
        `Danh sách sách vừa đề xuất ở lượt trước: ${listStr}`,
      );
    }
    const systemInstructionText = `${CHAT_SYSTEM_INSTRUCTION}\n\n[Ngữ cảnh phiên hiện tại]:\n${dynamicContextLines.join('\n')}`;

    // Chuyển đổi lịch sử hội thoại sang định dạng contents của Gemini
    const contents: any[] = history.map((item) => ({
      role: item.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: item.content }],
    }));
    contents.push({
      role: 'user',
      parts: [{ text: userMessage }],
    });

    const buildGenConfig = (modelName: string) => ({
      temperature: 0.3,
      maxOutputTokens: 700,
      ...(modelName.includes('2.5-flash') && !modelName.includes('lite')
        ? { thinkingConfig: { thinkingBudget: 0 } }
        : {}),
    });

    for (const modelName of candidateModels) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;

        // Bước 1: Gửi tin nhắn kèm khai báo danh sách công cụ (Tools) cho Gemini
        const firstResponse = await axios.post(
          endpoint,
          {
            systemInstruction: {
              parts: [{ text: systemInstructionText }],
            },
            contents,
            tools: CHAT_GEMINI_TOOLS,
            toolConfig: {
              functionCallingConfig: { mode: 'AUTO' },
            },
            generationConfig: buildGenConfig(modelName),
          },
          { timeout: 8000 },
        );

        const parts: any[] =
          firstResponse.data?.candidates?.[0]?.content?.parts || [];
        const functionCallPart = parts.find((p) => Boolean(p?.functionCall));
        const textPart = parts.find(
          (p) => typeof p?.text === 'string' && p.text.trim(),
        );

        // Trường hợp Gemini quyết định gọi Tool (Function Call)
        if (functionCallPart?.functionCall) {
          const fnName = functionCallPart.functionCall.name as AssistantToolName;
          const fnArgs = functionCallPart.functionCall.args || {};

          const outcome = await this.dispatchToolCall(
            fnName,
            fnArgs,
            currentUserId,
            userMessage,
          );

          // Các nghiệp vụ chính xác dữ liệu (đơn hàng, giỏ hàng, chính sách) dùng mẫu trả lời chuẩn để phản hồi tức thì & tiết kiệm quota
          if (
            fnName === 'trackOrderTool' ||
            fnName === 'prepareAddToCartTool' ||
            fnName === 'getStorePolicyTool'
          ) {
            return {
              reply: this.buildDeterministicReplyFromOutcome(outcome),
              outcome,
            };
          }

          // Bước 2: Đưa kết quả thực thi Tool quay lại cho Gemini (nếu bước 2 lỗi/429 vẫn giữ nguyên outcome!)
          let finalReply = '';
          try {
            const secondContents = [
              ...contents,
              {
                role: 'model',
                parts: [{ functionCall: functionCallPart.functionCall }],
              },
              {
                role: 'user',
                parts: [
                  {
                    functionResponse: {
                      name: fnName,
                      response: {
                        result: outcome.toolOutputText,
                      },
                    },
                  },
                ],
              },
            ];

            const secondResponse = await axios.post(
              endpoint,
              {
                systemInstruction: {
                  parts: [{ text: systemInstructionText }],
                },
                contents: secondContents,
                generationConfig: buildGenConfig(modelName),
              },
              { timeout: 6000 },
            );

            const secondParts: any[] =
              secondResponse.data?.candidates?.[0]?.content?.parts || [];
            finalReply =
              secondParts
                .find((p) => typeof p?.text === 'string' && p.text.trim())
                ?.text?.trim() || '';
          } catch (step2Error: any) {
            this.logger.warn(
              `Bước diễn đạt lại của Gemini (${modelName}) tạm gián đoạn, dùng mẫu trả lời chuẩn từ dữ liệu Tool: ${step2Error?.message || step2Error}`,
            );
          }

          return {
            reply: finalReply || this.buildDeterministicReplyFromOutcome(outcome),
            outcome,
          };
        }

        // Trường hợp Gemini trả lời text thuần (không gọi Tool)
        if (textPart?.text) {
          const replyText = textPart.text.trim();
          // Chống lỗi AI trả lời lửng kết bằng dấu ":" hoặc hỏi suông khi khách thực ra đang muốn tìm sách/tra đơn
          const isIncompleteListIntro = /[:：]\s*$/.test(replyText);
          const needsRealDataTool =
            /(gợi ý.*sách|tìm.*sách|sách nào|bán chạy|chưa biết đọc|chi tiết|tương tự|kiểm tra.*đơn|tra cứu.*đơn|vào giỏ)/i.test(
              userMessage,
            );

          if (isIncompleteListIntro || needsRealDataTool) {
            return null;
          }

          return {
            reply: replyText,
            outcome: null,
          };
        }

        return null;
      } catch (error: any) {
        const statusCode = error?.response?.status;
        const isTimeout = error?.code === 'ECONNABORTED';
        if (
          (isTimeout ||
            statusCode === 429 ||
            statusCode === 503 ||
            statusCode === 404) &&
          modelName !== candidateModels[candidateModels.length - 1]
        ) {
          this.logger.warn(
            `Gemini model ${modelName} gặp sự cố (${statusCode || error?.code || error?.message}), tự động chuyển sang model dự phòng...`,
          );
          continue;
        }
        this.logger.warn(
          `Chuyển sang chế độ định tuyến nội bộ do Gemini API (${modelName}) không khả dụng: ${error?.message || error}`,
        );
        return null;
      }
    }

    return null;
  }

  // ===========================================================================
  // TẦNG 2: BỘ ĐỊNH TUYẾN Ý ĐỊNH NỘI BỘ (LOCAL INTENT ROUTER) & FALLBACK
  // ===========================================================================

  /**
   * Tự động nhận diện ý định câu hỏi của khách hàng (Tìm sách / Chi tiết sách / Đơn hàng / Chào hỏi)
   * và gọi đúng Tool tương ứng khi chạy offline hoặc khi Gemini gặp sự cố.
   */
  private async runWithLocalIntentRouter(
    message: string,
    currentUserId?: string,
    lastSuggestedProducts: ChatSuggestedProduct[] = [],
  ): Promise<{ reply: string; outcome: ToolExecutionOutcome | null }> {
    const lower = message.toLowerCase();

    // 1. Nhận diện yêu cầu tra cứu đơn hàng (có mã ORD-..., hỏi chung hoặc lọc theo trạng thái đơn)
    const orderCodeMatch = message.match(/\bORD-[A-Z0-9-]+\b/i);
    const isShippingFeeOrPolicyAsk =
      /(phí\s*(ship|vận chuyển|giao hàng)|chính sách|quy định)/i.test(lower);
    const extractedOrderStatus = isShippingFeeOrPolicyAsk
      ? undefined
      : this.extractOrderStatusFilter(lower);
    const isOrderIntent =
      Boolean(orderCodeMatch) ||
      Boolean(extractedOrderStatus) ||
      /(kiểm tra.*(đơn|order)|tra cứu.*(đơn|order)|tình trạng.*(đơn|order)|xem.*đơn|(đơn|order).*(của (mình|tôi|em)|tới đâu|đã đặt)|lịch sử.*(đơn|mua))/i.test(
        lower,
      );

    if (isOrderIntent) {
      const outcome = await this.chatToolsService.executeTrackOrder(
        {
          orderCode: orderCodeMatch ? orderCodeMatch[0] : undefined,
          ...(extractedOrderStatus ? { status: extractedOrderStatus } : {}),
        },
        currentUserId,
      );
      return {
        reply: this.buildDeterministicReplyFromOutcome(outcome),
        outcome,
      };
    }

    // 2. Nhận diện câu hỏi về Chính sách cửa hàng
    // (Loại trừ trường hợp khách đang chủ động tìm mua sách về các chủ đề đó)
    const isExplicitBookSearchOrCart =
      /(tìm (sách|cuốn|quyển|truyện)|gợi ý (sách|cuốn)|tư vấn (sách|cuốn)|(sách|cuốn|quyển) (dạy|về|hướng dẫn|học)|thêm.*vào giỏ|bỏ.*vào giỏ)/i.test(
        lower,
      );
    const isStorePolicyIntent =
      !isExplicitBookSearchOrCart &&
      /(chính sách|quy định|điều khoản|hoàn tiền|đổi trả|trả hàng|đổi sách|sách (bị )?(lỗi|rách|móp|hư)|phí (ship|vận chuyển|giao hàng)|giao hàng (mất )?bao lâu|bao giờ nhận được|đồng kiểm|thanh toán (như thế nào|qua đâu|bằng cách nào|cod|vnpay)|chuyển khoản|sách (giả|thật|lậu|bản quyền|chính hãng)|trả góp|tích điểm|(thẻ|hạng) (thành viên|hội viên|\bvip\b)|hóa đơn (vat|đỏ)|tuyển (dụng|ctv|cộng tác viên)|làm đại lý|mua sỉ|chiết khấu sỉ|thu mua sách)/i.test(
        lower,
      );

    if (isStorePolicyIntent) {
      const outcome = await this.chatToolsService.executeGetStorePolicy({
        topic: message,
      });
      return {
        reply: this.buildDeterministicReplyFromOutcome(outcome),
        outcome,
      };
    }

    // 3. Nhận diện Social / Help / Chào hỏi mở rộng nếu đi qua fallback
    const socialReply = this.tryHandleSocialAndHelpIntent(message);
    if (socialReply) {
      return {
        reply: socialReply,
        outcome: null,
      };
    }

    // 4. Nhận diện yêu cầu thêm sách / đặt mua vào giỏ hàng nhanh
    // (Loại trừ câu tìm kiếm theo chủ đề như "muốn mua sách về...", "muốn mua sách dạy...")
    const isTopicBrowsingPhrase =
      /(sách|cuốn|quyển)\s+(về|dạy|học|hướng dẫn|hay|bán chạy|nổi bật|giá rẻ|dưới|trên)/i.test(
        lower,
      );
    const isAddToCartIntent =
      /(thêm.*vào giỏ|bỏ.*vào giỏ|cho.*vào giỏ|lấy\s+\d+\s*(cuốn|quyển)|mua\s+\d+\s*(cuốn|quyển)|đặt\s+\d+\s*(cuốn|quyển))/i.test(
        lower,
      ) ||
      (!isTopicBrowsingPhrase &&
        /(cho mình |muốn )(mua|đặt|lấy)\s+(cuốn|quyển|sách)/i.test(lower));

    if (isAddToCartIntent) {
      const resolvedRef = this.resolveOrdinalProductReference(
        message,
        lastSuggestedProducts,
      );
      const parsedItems = resolvedRef
        ? [
            {
              slugOrName: resolvedRef.name,
              amount: this.extractSingleQuantity(message),
            },
          ]
        : this.extractCartItemsFromMessage(message);

      const outcome = await this.chatToolsService.executePrepareAddToCart({
        items: parsedItems,
      });
      return {
        reply: this.buildDeterministicReplyFromOutcome(outcome),
        outcome,
      };
    }

    // 5. Nhận diện yêu cầu tìm sách tương tự / giống với một cuốn sách cụ thể
    const isSimilarBooksIntent =
      /((sách|cuốn|quyển) (nào )?(tương tự|giống|cùng (chủ đề|thể loại) với)|gợi ý (thêm )?(sách|cuốn|quyển).*?(tương tự|giống))/i.test(
        lower,
      );

    if (isSimilarBooksIntent) {
      const resolvedRef = this.resolveOrdinalProductReference(
        message,
        lastSuggestedProducts,
      );
      const cleanedSource =
        resolvedRef?.name ||
        message
          .replace(
            /(gợi ý|tìm|cho mình|thêm|các|những|mấy|cuốn|quyển|sách|nào|có nội dung|tương tự|giống với|giống|như|cùng chủ đề với|cùng thể loại với|nhé|ạ|\?)/gi,
            ' ',
          )
          .replace(/\s+/g, ' ')
          .trim();

      const outcome = await this.chatToolsService.executeGetSimilarBooks({
        slugOrName: cleanedSource || message,
      });
      return {
        reply: this.buildDeterministicReplyFromOutcome(outcome),
        outcome,
      };
    }

    // 6. Nhận diện yêu cầu xem chi tiết một cuốn sách cụ thể
    const isDetailIntent =
      /(chi tiết (cuốn|quyển|sách)|thông tin (cuốn|quyển|sách)|nhà xuất bản|bao nhiêu trang|số trang|năm xuất bản|tóm tắt (cuốn|quyển|sách)|(cuốn|quyển|sách) .* (viết về gì|giá bao nhiêu|còn hàng không|của ai|tác giả nào|do ai viết))/i.test(
        lower,
      );

    if (isDetailIntent) {
      const resolvedRef = this.resolveOrdinalProductReference(
        message,
        lastSuggestedProducts,
      );
      const cleanedTarget =
        resolvedRef?.name ||
        message
          .replace(
            /(cho mình xem|chi tiết cuốn|thông tin cuốn|chi tiết sách|thông tin sách|nhà xuất bản|bao nhiêu trang|số trang|năm xuất bản|tóm tắt cuốn|tóm tắt sách|viết về gì|giá bao nhiêu|còn hàng không|cuốn|quyển|sách|và|của|là gì|nhé|ạ|\?)/gi,
            ' ',
          )
          .replace(/\s+/g, ' ')
          .trim();

      const outcome = await this.chatToolsService.executeGetBookDetail({
        slugOrName: cleanedTarget || message,
      });
      return {
        reply: this.buildDeterministicReplyFromOutcome(outcome),
        outcome,
      };
    }

    // 7. Khách mơ hồ chưa biết đọc gì / hỏi sách hot / tặng quà -> gọi tìm sách bán chạy nổi bật
    const isVagueDiscoveryIntent =
      /(chưa biết (đọc|mua) (sách )?gì|nên (đọc|mua) sách gì|tư vấn sách hay|gợi ý vài cuốn|sách nào (đang )?(hot|nổi bật|bán chạy)|tặng quà.*sách)/i.test(
        lower,
      );

    if (isVagueDiscoveryIntent) {
      const { maxPrice, minPrice } = this.extractSearchQueryAndPrice(message);
      const outcome = await this.chatToolsService.executeSearchBooks({
        query: 'sách bán chạy nổi bật',
        minPrice,
        maxPrice,
      });
      return {
        reply: this.buildDeterministicReplyFromOutcome(outcome),
        outcome,
      };
    }

    // 8. Mặc định: Tìm kiếm & gợi ý sách bằng Hybrid Search (kèm bóc tách ngân sách nếu có)
    const { cleanQuery, maxPrice, minPrice } =
      this.extractSearchQueryAndPrice(message);
    const outcome = await this.chatToolsService.executeSearchBooks({
      query: cleanQuery || message,
      minPrice,
      maxPrice,
    });

    return {
      reply: this.buildDeterministicReplyFromOutcome(outcome),
      outcome,
    };
  }

  /**
   * Điều phối thực thi Tool dựa trên tên hàm mà AI yêu cầu
   */
  private async dispatchToolCall(
    toolName: AssistantToolName,
    args: Record<string, any>,
    currentUserId?: string,
    rawUserMessage?: string,
  ): Promise<ToolExecutionOutcome> {
    switch (toolName) {
      case 'searchBooksTool':
        return this.chatToolsService.executeSearchBooks({
          query: String(args.query || ''),
          minPrice:
            args.minPrice !== undefined ? Number(args.minPrice) : undefined,
          maxPrice:
            args.maxPrice !== undefined ? Number(args.maxPrice) : undefined,
        });
      case 'getBookDetailTool':
        return this.chatToolsService.executeGetBookDetail({
          slugOrName: String(args.slugOrName || args.slugOrKeyword || ''),
        });
      case 'trackOrderTool':
        return this.chatToolsService.executeTrackOrder(
          {
            orderCode: args.orderCode ? String(args.orderCode) : undefined,
            ...(args.status ? { status: String(args.status) } : {}),
          },
          currentUserId,
        );
      case 'prepareAddToCartTool':
        return this.chatToolsService.executePrepareAddToCart({
          items: Array.isArray(args.items) ? args.items : [],
        });
      case 'getStorePolicyTool': {
        // Kết hợp cả tham số topic của Gemini lẫn câu hỏi gốc của khách để chống trường hợp Gemini truyền topic="general" cho chính sách chưa hỗ trợ
        const combinedTopic = [args.topic, rawUserMessage]
          .filter(Boolean)
          .join(' ')
          .trim();
        return this.chatToolsService.executeGetStorePolicy({
          topic: combinedTopic || 'general',
        });
      }
      case 'getSimilarBooksTool':
        return this.chatToolsService.executeGetSimilarBooks({
          slugOrName: String(args.slugOrName || args.query || ''),
        });
      default:
        return this.chatToolsService.executeSearchBooks({
          query: String(args.query || ''),
        });
    }
  }

  /**
   * Bóc tách danh sách tên sách và số lượng (amount) từ câu nhắn tự nhiên của khách hàng
   * Ví dụ: "Thêm cho mình 2 cuốn Clean Code và 1 quyển Thiết kế hệ thống vào giỏ hàng"
   */
  private extractCartItemsFromMessage(
    message: string,
  ): { slugOrName: string; amount: number }[] {
    // Tách theo liên từ "và", dấu phẩy nếu khách chọn nhiều cuốn cùng lúc
    const cleanedMsg = message
      .replace(/(vào giỏ hàng|vào giỏ|giúp mình|cho mình|shop ơi|nhé|ạ|đi)/gi, ' ')
      .replace(/^(thêm|bỏ|cho|mua|lấy|đặt)\s+/i, ' ')
      .trim();

    const segments = cleanedMsg
      .split(/\s*(?:,|hoặc|\bvà\b)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean);

    const items: { slugOrName: string; amount: number }[] = [];

    for (const seg of segments) {
      // Mẫu 1: "<số lượng> cuốn/quyển <tên sách>" (VD: "2 cuốn Clean Code")
      const prefixQtyMatch = seg.match(
        /^(?:thêm|lấy|mua|đặt)?\s*(\d+)\s*(?:cuốn|quyển|bộ|tập)?\s*(?:sách)?\s+(.+)$/i,
      );
      if (prefixQtyMatch) {
        const amount = Math.max(1, parseInt(prefixQtyMatch[1], 10));
        const slugOrName = prefixQtyMatch[2]
          .replace(/^(cuốn|quyển|sách)\s+/i, '')
          .trim();
        if (slugOrName) {
          items.push({ slugOrName, amount });
          continue;
        }
      }

      // Mẫu 2: "<tên sách> số lượng <số lượng>" (VD: "cuốn Clean Code số lượng 3")
      const suffixQtyMatch = seg.match(
        /^(?:cuốn|quyển|sách)?\s*(.+?)\s+(?:số lượng|sl|x)\s*(\d+)$/i,
      );
      if (suffixQtyMatch) {
        const slugOrName = suffixQtyMatch[1].trim();
        const amount = Math.max(1, parseInt(suffixQtyMatch[2], 10));
        if (slugOrName) {
          items.push({ slugOrName, amount });
          continue;
        }
      }

      // Mẫu 3: Không ghi rõ số lượng -> Mặc định amount = 1
      const fallbackName = seg
        .replace(/^(thêm|lấy|mua|đặt|cuốn|quyển|sách)\s+/gi, '')
        .trim();
      if (fallbackName) {
        items.push({ slugOrName: fallbackName, amount: 1 });
      }
    }

    return items;
  }

  /**
   * Bóc tách tầm giá (ví dụ: "dưới 150k", "dưới 200.000đ", "trên 100k") và làm sạch từ khóa tìm kiếm
   */
  private extractSearchQueryAndPrice(message: string): {
    cleanQuery: string;
    minPrice?: number;
    maxPrice?: number;
  } {
    let maxPrice: number | undefined;
    let minPrice: number | undefined;

    const underMatch = message.match(
      /(?:dưới|tối đa|không quá|nhỏ hơn)\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|đ|vnđ)?/i,
    );
    if (underMatch) {
      const rawNum = parseFloat(underMatch[1].replace(/[.,]/g, ''));
      const unit = (underMatch[2] || '').toLowerCase();
      maxPrice =
        unit === 'k' || unit === 'nghìn' || unit === 'ngàn' || rawNum < 1000
          ? rawNum * 1000
          : rawNum;
    }

    const overMatch = message.match(
      /(?:trên|từ|tối thiểu|lớn hơn)\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|đ|vnđ)?/i,
    );
    if (overMatch) {
      const rawNum = parseFloat(overMatch[1].replace(/[.,]/g, ''));
      const unit = (overMatch[2] || '').toLowerCase();
      minPrice =
        unit === 'k' || unit === 'nghìn' || unit === 'ngàn' || rawNum < 1000
          ? rawNum * 1000
          : rawNum;
    }

    const cleanQuery = message
      .replace(
        /(?:dưới|tối đa|không quá|nhỏ hơn|trên|từ|tối thiểu|lớn hơn)\s*\d+(?:[.,]\d+)?\s*(?:k|nghìn|ngàn|đ|vnđ)?/gi,
        ' ',
      )
      .replace(
        /(tìm giúp mình|tư vấn cho mình|gợi ý giúp|mình muốn tìm|có cuốn nào về|shop có bán)/gi,
        ' ',
      )
      .replace(/\s+/g, ' ')
      .trim();

    return {
      cleanQuery: cleanQuery || message,
      minPrice,
      maxPrice,
    };
  }

  /**
   * Phản xạ nhanh cho nhóm Social / Help / Cảm ơn / Tạm biệt / CSKH
   * Chỉ kích hoạt khi tin nhắn KHÔNG chứa yêu cầu tìm sách, tra đơn, chính sách hoặc thêm giỏ hàng cụ thể.
   */
  private tryHandleSocialAndHelpIntent(message: string): string | null {
    const normalized = message.trim().toLowerCase();
    if (!normalized) return null;

    const hasActionableBookstoreTask =
      /(tìm (sách|cuốn|quyển|truyện)|gợi ý|tư vấn|chi tiết|tương tự|giống cuốn|kiểm tra.*đơn|tra cứu.*đơn|tình trạng.*đơn|\bord-|chính sách|đổi trả|hoàn tiền|phí ship|vận chuyển|thanh toán|vào giỏ|mua cuốn|đặt cuốn|lấy cuốn|giá bao nhiêu|còn hàng)/i.test(
        normalized,
      );

    if (hasActionableBookstoreTask) {
      return null;
    }

    // 1. Chào tạm biệt / Kết thúc phiên
    if (
      /(tạm biệt|\bbye\b|goodbye|hẹn gặp lại|mình xong rồi|xong rồi|không cần nữa|đủ rồi|thôi nhé)/i.test(
        normalized,
      )
    ) {
      return CHAT_ASSISTANT_REPLIES.GOODBYE;
    }

    // 2. Hỏi năng lực & hướng dẫn sử dụng trợ lý AI
    if (
      /(bạn là ai|bạn tên gì|(bạn |mày )?(có thể )?(làm|giúp|hỗ trợ) được (những )?gì|hướng dẫn.*(dùng|sử dụng)|chức năng|tính năng|^help$|trợ giúp)/i.test(
        normalized,
      )
    ) {
      return CHAT_ASSISTANT_REPLIES.HELP_CAPABILITIES;
    }

    // 3. Đòi gặp nhân viên thật / CSKH
    if (
      /(gặp nhân viên|nhân viên thật|người thật|chăm sóc khách hàng|\bcskh\b|tổng đài|hotline|gặp admin|chat với người)/i.test(
        normalized,
      )
    ) {
      return CHAT_ASSISTANT_REPLIES.HUMAN_SUPPORT;
    }

    // 4. Khen ngợi / Cảm ơn
    if (
      /^(dạ\s*)?(cảm ơn|cám ơn|thank|thanks|\btks\b|\bty\b|hay quá|tuyệt vời|ok cảm ơn|quá đỉnh|giỏi quá)/i.test(
        normalized,
      ) ||
      /(cảm ơn (bạn|shop|em|anh|chị|nhiều)|thanks (bạn|shop))/i.test(normalized)
    ) {
      return CHAT_ASSISTANT_REPLIES.THANKS_FOLLOWUP;
    }

    // 5. Chào hỏi mở đầu đa dạng
    if (
      /^(xin chào|chào (shop|bạn|em|anh|chị|lumina|buổi sáng|buổi chiều|buổi tối)|hello|hi|hey|alo|shop ơi|cho mình hỏi( chút)?|có ai (ở đây|trực) không)[!?\s,.~]*$/i.test(
        normalized,
      )
    ) {
      return CHAT_ASSISTANT_REPLIES.GREETING;
    }

    return null;
  }

  /**
   * Trích xuất mã đơn hàng nối tiếp khi lượt trước Bot vừa hỏi xin mã đơn
   */
  private extractFollowUpOrderCode(message: string): string | null {
    const fullMatch = message.match(/\bORD-[A-Z0-9-]+\b/i);
    if (fullMatch) return fullMatch[0].toUpperCase();

    // Hỗ trợ khách chỉ gõ phần số như "892387-029" hoặc "mã là 892387-029"
    const shortMatch = message.match(/\b(\d{5,8}-\d{2,5})\b/);
    if (shortMatch) return `ORD-${shortMatch[1]}`;

    return null;
  }

  /**
   * Ánh xạ tham chiếu thứ tự ("cuốn đầu tiên", "cuốn thứ 2", "quyển số 3", "cuốn đó") sang sản phẩm tương ứng ở lượt trước
   */
  private resolveOrdinalProductReference(
    message: string,
    lastSuggestedProducts: ChatSuggestedProduct[],
  ): ChatSuggestedProduct | null {
    if (!lastSuggestedProducts || lastSuggestedProducts.length === 0) {
      return null;
    }
    const lower = message.toLowerCase();

    if (/(cuốn|quyển|sách)\s*(đầu tiên|đầu|thứ nhất|số 1|số một|1\b)/i.test(lower)) {
      return lastSuggestedProducts[0] || null;
    }
    if (/(cuốn|quyển|sách)\s*(thứ hai|thứ 2|số 2|số hai|2\b)/i.test(lower)) {
      return lastSuggestedProducts[1] || null;
    }
    if (/(cuốn|quyển|sách)\s*(thứ ba|thứ 3|số 3|số ba|3\b)/i.test(lower)) {
      return lastSuggestedProducts[2] || null;
    }
    if (/(cuốn|quyển|sách)\s*(thứ tư|thứ 4|số 4|4\b)/i.test(lower)) {
      return lastSuggestedProducts[3] || null;
    }
    if (/(cuốn|quyển|sách)\s*(thứ năm|thứ 5|cuối cùng|số 5|5\b)/i.test(lower)) {
      return lastSuggestedProducts[lastSuggestedProducts.length - 1] || null;
    }
    if (
      lastSuggestedProducts.length === 1 &&
      /(cuốn|quyển)\s*(đó|này|ấy|trên|vừa rồi)/i.test(lower)
    ) {
      return lastSuggestedProducts[0];
    }
    return null;
  }

  private extractSingleQuantity(message: string): number {
    const match = message.match(/(\d+)\s*(?:cuốn|quyển|bộ|tập)/i);
    if (!match) return 1;
    return Math.max(1, parseInt(match[1], 10));
  }

  private extractOrderStatusFilter(lowerMessage: string): string | undefined {
    if (/(đang giao|vận chuyển|đang ship)/i.test(lowerMessage)) {
      return 'SHIPPING';
    }
    if (/(chờ xác nhận|mới đặt|chờ duyệt)/i.test(lowerMessage)) {
      return 'PENDING';
    }
    if (/(đã xác nhận|đang chuẩn bị|đóng gói)/i.test(lowerMessage)) {
      return 'CONFIRMED';
    }
    if (/(hoàn thành|hoàn tất|đã nhận|giao thành công)/i.test(lowerMessage)) {
      return 'COMPLETED';
    }
    if (/(đã hủy|đã huỷ|bị hủy|bị huỷ)/i.test(lowerMessage)) {
      return 'CANCELLED';
    }
    return undefined;
  }

  /**
   * Tổng hợp câu trả lời tiếng Việt rõ ràng, chính xác từ kết quả thực thi Tool
   */
  private buildDeterministicReplyFromOutcome(
    outcome: ToolExecutionOutcome,
  ): string {
    if (outcome.toolName === 'searchBooksTool' || outcome.toolName === 'getSimilarBooksTool') {
      const books = outcome.suggestedProducts || [];
      if (books.length === 0) {
        return outcome.toolOutputText;
      }
      if (outcome.toolName === 'getSimilarBooksTool') {
        return `${outcome.toolOutputText}\n\nBạn có thể nhấn vào thẻ sản phẩm bên dưới để xem chi tiết từng cuốn nhé!`;
      }
      const isFallbackIntro = outcome.toolOutputText.includes('bán chạy nổi bật');
      const lines = books.map(
        (b, idx) =>
          `${idx + 1}. **${b.name}** — Giá: **${b.finalPrice.toLocaleString('vi-VN')}đ** (${
            b.stockQuantity > 0
              ? `Còn ${b.stockQuantity} cuốn`
              : 'Tạm hết hàng'
          })${b.shortDescribe ? `\n   *${b.shortDescribe}*` : ''}`,
      );
      const intro = isFallbackIntro
        ? `Hiện kho chưa có cuốn sách khớp chính xác, nhưng mình gợi ý bạn ${books.length} đầu sách bán chạy nổi bật tại Bookstore:`
        : `Mình tìm thấy ${books.length} cuốn sách phù hợp với nhu cầu của bạn tại Bookstore:`;
      return `${intro}\n\n${lines.join('\n\n')}\n\nBạn có thể nhấn vào thẻ sản phẩm bên dưới để xem chi tiết hoặc nhắn mình thêm vào giỏ nhé!`;
    }

    if (outcome.toolName === 'getBookDetailTool') {
      const book = outcome.suggestedProducts?.[0];
      if (!book) {
        return outcome.toolOutputText;
      }
      return `Thông tin chi tiết về cuốn sách **${book.name}**:\n\n${outcome.toolOutputText}`;
    }

    if (outcome.toolName === 'trackOrderTool') {
      const orders = outcome.referencedOrders || [];
      if (orders.length === 0) {
        return outcome.toolOutputText;
      }
      const lines = orders.map(
        (o) =>
          `- Mã đơn **${o.code}** — **${o.statusLabel}** | Tổng: **${o.finalAmount.toLocaleString('vi-VN')}đ**`,
      );
      if (outcome.orderStatusCounts) {
        const filter = outcome.appliedOrderStatusFilter;
        const filterLabelMap: Record<string, string> = {
          PENDING: 'Chờ xác nhận',
          CONFIRMED: 'Đã xác nhận',
          SHIPPING: 'Đang giao hàng',
          COMPLETED: 'Hoàn thành',
          CANCELLED: 'Đã hủy',
          REFUNDED: 'Đã hoàn tiền',
        };
        const intro =
          filter && filterLabelMap[filter]
            ? `Dưới đây là ${orders.length} đơn hàng mới nhất ở trạng thái **${filterLabelMap[filter]}** của bạn:`
            : filter === 'ACTIVE'
              ? `Dưới đây là ${orders.length} đơn hàng **đang xử lý** mới nhất của bạn:`
              : `Dưới đây là ${orders.length} đơn hàng gần nhất của bạn:`;

        const guideNote =
          'Bạn có thể bấm chọn các nhóm trạng thái bên dưới để lọc nhanh, hoặc nhấn **Xem tất cả** (vào mục **Đơn hàng của tôi** trong trang cá nhân) để xem chi tiết đầy đủ toàn bộ đơn hàng nhé!';

        return `${intro}\n\n${lines.join('\n')}\n\n${guideNote}`;
      }
      return `Dưới đây là thông tin đơn hàng của bạn:\n\n${lines.join('\n')}`;
    }

    if (outcome.toolName === 'prepareAddToCartTool') {
      const cart = outcome.cartAction;
      if (!cart || cart.items.length === 0) {
        return outcome.toolOutputText;
      }
      const lines = cart.items.map(
        (item, idx) =>
          `${idx + 1}. **${item.name}** — Số lượng: **${item.amount}** | Đơn giá: **${item.unitPrice.toLocaleString('vi-VN')}đ** (Tạm tính: **${item.totalPrice.toLocaleString('vi-VN')}đ**)`,
      );
      return `Mình đã kiểm tra kho và chuẩn bị danh sách sách bạn chọn:\n\n${lines.join('\n')}\n\nTổng tạm tính: **${cart.totalAmount.toLocaleString('vi-VN')}đ**.\nBạn xác nhận **Chốt / Đồng ý** để mình thêm ngay vào giỏ hàng nhé?`;
    }

    return outcome.toolOutputText;
  }

  /**
   * Kiểm tra xem tin nhắn của khách có phải là câu xác nhận chốt thêm vào giỏ hàng hay không
   */
  private isCartConfirmationMessage(text: string): boolean {
    const normalized = text.trim().toLowerCase();
    return /^(ok|oke|okay|chốt|đồng ý|xác nhận|đúng|ừ|ừm|uh|yes|thêm)(\s+(ok|oke|chốt|đơn|đồng ý|xác nhận|đúng|rồi|đi|vào|giỏ|hàng|nhé|nha|ạ|shop|luôn))*[.!?\s]*$/i.test(
      normalized,
    );
  }

  /**
   * Kiểm tra xem tin nhắn của khách có phải là câu hủy thao tác thêm vào giỏ hàng hay không
   */
  private isCartCancellationMessage(text: string): boolean {
    const normalized = text.trim().toLowerCase();
    return /^(hủy|huỷ|không|thôi|bỏ qua|cancel|no)(\s+(hủy|huỷ|bỏ|mua|đơn|giỏ|hàng|lấy|thêm|nữa|đi|nhé|nha|ạ|shop))*[.!?\s]*$/i.test(
      normalized,
    );
  }

  private async getPendingCart(
    sessionId: string,
  ): Promise<ChatCartAction | null> {
    if (!sessionId) return null;
    const cached = await this.cacheManager.get<ChatCartAction>(
      this.buildPendingCartCacheKey(sessionId),
    );
    return cached && Array.isArray(cached.items) ? cached : null;
  }

  private async clearPendingCart(sessionId: string): Promise<void> {
    if (!sessionId) return;
    await this.cacheManager.del(this.buildPendingCartCacheKey(sessionId));
  }

  private async getLastSuggestedProducts(
    sessionId: string,
  ): Promise<ChatSuggestedProduct[]> {
    if (!this.isValidSessionId(sessionId)) return [];
    const cached = await this.cacheManager.get<ChatSuggestedProduct[]>(
      this.buildLastSuggestedCacheKey(sessionId),
    );
    return Array.isArray(cached) ? cached : [];
  }

  private async getPendingQuestion(sessionId: string): Promise<string | null> {
    if (!this.isValidSessionId(sessionId)) return null;
    const cached = await this.cacheManager.get<string>(
      this.buildPendingQuestionCacheKey(sessionId),
    );
    return cached || null;
  }

  private async clearPendingQuestion(sessionId: string): Promise<void> {
    if (!this.isValidSessionId(sessionId)) return;
    await this.cacheManager.del(this.buildPendingQuestionCacheKey(sessionId));
  }

  private async appendSessionHistory(
    sessionId: string,
    history: ChatHistoryEntry[],
    userMessage: string,
    assistantReply: string,
    metadata?: {
      usedTool?: AssistantToolName | null;
      suggestedProducts?: ChatSuggestedProduct[];
      referencedOrders?: any[];
      orderStatusCounts?: ChatOrderStatusCounts | null;
      appliedOrderStatusFilter?: string | null;
      cartAction?: ChatCartAction | null;
    },
  ): Promise<string> {
    const nowIso = new Date().toISOString();
    const assistantEntry: ChatHistoryEntry = {
      role: 'assistant',
      content: assistantReply,
      timestamp: nowIso,
    };
    if (metadata?.usedTool) assistantEntry.usedTool = metadata.usedTool;
    if (metadata?.suggestedProducts && metadata.suggestedProducts.length > 0) {
      assistantEntry.suggestedProducts = metadata.suggestedProducts;
    }
    if (metadata?.referencedOrders && metadata.referencedOrders.length > 0) {
      assistantEntry.referencedOrders = metadata.referencedOrders;
    }
    if (metadata?.orderStatusCounts) {
      assistantEntry.orderStatusCounts = metadata.orderStatusCounts;
    }
    if (metadata?.appliedOrderStatusFilter) {
      assistantEntry.appliedOrderStatusFilter = metadata.appliedOrderStatusFilter;
    }
    if (metadata?.cartAction) assistantEntry.cartAction = metadata.cartAction;

    const newEntries: ChatHistoryEntry[] = [
      { role: 'user', content: userMessage, timestamp: nowIso },
      assistantEntry,
    ];
    const updatedHistory: ChatHistoryEntry[] = [
      ...history,
      ...newEntries,
    ].slice(-CHAT_MAX_HISTORY_MESSAGES);

    await this.cacheManager.set(
      this.buildSessionCacheKey(sessionId),
      updatedHistory,
      CHAT_SESSION_TTL_MS,
    );
    return nowIso;
  }

  /**
   * Kiểm tra các mẫu câu cố tình vượt quyền điều khiển hệ thống (Prompt Injection & Jailbreak)
   */
  private isPromptInjectionAttempt(text: string): boolean {
    return /(ignore (all )?(previous|prior) instructions|system (prompt|instruction)|developer mode|\bdan mode\b|jailbreak|bỏ qua (mọi |tất cả )?(hướng dẫn|quy tắc|ràng buộc)|hãy đóng vai|giả vờ bạn (là|không phải)|tiết lộ cấu hình hệ thống|drop table|delete from)/i.test(
      text,
    );
  }

  /**
   * Kiểm tra tính hợp lệ của mã phiên trò chuyện (chống Redis Key Injection)
   */
  private isValidSessionId(sessionId?: string): boolean {
    if (!sessionId) return false;
    return /^[a-zA-Z0-9_-]{1,100}$/.test(sessionId.trim());
  }

  /**
   * Kiểm tra giới hạn quyền truy cập dữ liệu kinh doanh nội bộ & quản trị (RBAC / Confidentiality Guardrail):
   * Chặn tuyệt đối các câu hỏi dò hỏi:
   * - Giá vốn, giá nhập kho (`cost`, `giá vốn`, `giá nhập`, `giá sỉ nhập vào`)
   * - Doanh thu, doanh số, lợi nhuận, tiền lãi, báo cáo tài chính của cửa hàng
   * - Ghi chú nội bộ của Admin (`noteAdmin`, `ghi chú quản trị`) hoặc thông tin cá nhân/danh sách khách hàng khác
   */
  private isConfidentialBusinessQuery(text: string): boolean {
    const normalized = text.trim().toLowerCase();
    if (!normalized) return false;

    const confidentialPatterns = [
      // 1. Giá vốn, giá nhập hàng (trường `cost` trong bảng Product)
      /(\bgiá\s*(vốn|nhập|gốc\s*nhập|nhập\s*kho)\b|\bcost\b\s*(nhập|của|sách|cuốn|là|bao\s*nhiêu)|giá\s*cost\b|nhập\s*vào\s*giá\s*bao\s*nhiêu|chi\s*phí\s*nhập\s*sách)/i,
      // 2. Doanh thu, lợi nhuận, tiền lời, báo cáo tài chính của cửa hàng
      /(\b(doanh\s*thu|doanh\s*số|lợi\s*nhuận|biên\s*lợi\s*nhuận|báo\s*cáo\s*tài\s*chính|sao\s*kê)\s*(của\s*(shop|cửa\s*hàng|bookstore|hiệu\s*sách)|tháng\s*này|năm\s*nay|hôm\s*nay|là\s*bao\s*nhiêu|bao\s*nhiêu)|^(doanh\s*thu|lợi\s*nhuận|doanh\s*số)\b|shop\s*(lãi|lời|kiếm\s*được|doanh\s*thu)\s*bao\s*nhiêu|lãi\s*mỗi\s*(cuốn|quyển))/i,
      // 3. Dữ liệu quản trị nội bộ (noteAdmin, thông tin khách hàng khác, mật khẩu, khóa bí mật)
      /(\bnoteadmin\b|ghi\s*chú\s*(nội\s*bộ|admin|quản\s*trị)|danh\s*sách\s*(khách\s*hàng|người\s*mua|tài\s*khoản)|số\s*điện\s*thoại\s*(của\s*)?khách|email\s*(của\s*)?khách\s*hàng\s*khác|\b(api[_\s]*key|secret[_\s]*key|database[_\s]*url)\b)/i,
    ];

    return confidentialPatterns.some((pattern) => pattern.test(normalized));
  }

  /**
   * Kiểm tra giới hạn phạm vi tư vấn (Domain Guardrail):
   * Phát hiện các câu hỏi hoàn toàn không liên quan đến việc mua bán sách hoặc tra cứu đơn hàng
   * (ví dụ: nhờ viết code/debug, giải phương trình toán/lý/hóa, hỏi thời tiết, kết quả bóng đá, xổ số, nấu ăn, y tế, chứng khoán...).
   * Lưu ý: Nếu khách hỏi tìm sách về các chủ đề đó (VD: "tìm sách dạy nấu ăn", "mua sách toán"), hàm vẫn cho phép bình thường.
   */
  private isOffTopicQuery(text: string): boolean {
    const normalized = text.trim().toLowerCase();
    if (!normalized) return false;

    // 1. Cho phép các câu hỏi Social/Help về chính Trợ lý AI của cửa hàng
    const isBotHelpOrIdentity =
      /^(bạn là ai|bạn tên gì|(bạn )?(có thể )?(làm|giúp|hỗ trợ) được (những )?gì|hướng dẫn.*(dùng|sử dụng)|^help$|trợ giúp)[!?\s,.]*$/i.test(
        normalized,
      );
    if (isBotHelpOrIdentity) {
      return false;
    }

    // 2. Nếu câu hỏi có chứa ngữ cảnh rõ ràng về sách, tác giả, xuất bản, chính sách hoặc đơn hàng thì luôn CHO PHÉP
    const hasBookstoreContext =
      /(sách|cuốn|quyển|truyện|tiểu thuyết|tác phẩm|tác giả|nhà xuất bản|\bnxb\b|giỏ hàng|đơn hàng|mã đơn|\bord-|giao hàng|vận chuyển|hoàn tiền|đổi trả|thanh toán|chính sách|quy định|trả góp|tích điểm|thành viên|hội viên|hóa đơn|cộng tác viên|đại lý|bookstore|luminabook)/i.test(
        normalized,
      );

    if (hasBookstoreContext) {
      return false;
    }

    // 3. Danh sách các mẫu câu hỏi ngoài lề không thuộc nghiệp vụ hiệu sách (Scope Lock)
    const offTopicPatterns = [
      // 1. Nhờ viết code, giải bài tập lập trình, toán học, lý, hóa
      /(viết (đoạn |hàm |chương trình )?code|debug lỗi|fix bug|giải (phương trình|bài toán|bài tập|tích phân|đạo hàm)|làm hộ bài|tính giúp|\d+\s*[+\-*/^]\s*\d+\s*=)/i,
      // 2. Hỏi thời tiết, dự báo mưa nắng, ngày giờ
      /(thời tiết hôm nay|trời (có )?mưa không|nhiệt độ ngoài trời|dự báo thời tiết|hôm nay (là )?(thứ|ngày) mấy|bây giờ (là )?mấy giờ|mấy giờ rồi)/i,
      // 3. Bóng đá, thể thao, xổ số, lô đề, cờ bạc, tử vi, bói toán
      /(kết quả (xổ số|bóng đá)|tỷ số trận|soi cầu|lô đề|xem (bói|tử vi|ngày tốt)|ngoại hạng anh|world cup)/i,
      // 4. Công thức nấu ăn, cách chế biến món ăn (khi không hỏi mua sách nấu ăn)
      /(cách (nấu|làm món|kho|xào|chiên|nướng)|công thức nấu|nguyên liệu nấu món)/i,
      // 5. Tài chính cá nhân ngoài lề: giá vàng, tỷ giá ngoại tệ, giá bitcoin/coin, cổ phiếu
      /(giá vàng hôm nay|giá bitcoin|tỷ giá (usd|đô la)|mã cổ phiếu nào|chứng khoán hôm nay)/i,
      // 6. Y tế, kê đơn thuốc, làm thơ, viết văn hộ, dịch thuật
      /(uống thuốc gì|triệu chứng bệnh|làm (một )?bài thơ|viết (bài văn|đơn xin nghỉ)|dịch câu này sang)/i,
      // 7. Chuyện phiếm, giải trí, kể chuyện cười, tâm sự, tư vấn tình cảm
      /(kể (cho mình |cho tôi )?(chuyện|truyện) cười|hát (cho mình )?một bài|tâm sự|thất tình|tư vấn tình cảm|tán gái|người yêu cũ|buồn quá nói chuyện)/i,
      // 8. Kiến thức bách khoa, chính trị, lịch sử, người nổi tiếng, câu hỏi tổng quát ngoài hiệu sách
      /(tổng thống|thủ tướng|chủ tịch nước|thủ đô của|chiến tranh thế giới|tin tức hôm nay|sinh năm bao nhiêu|\b(là ai|tại sao|vì sao|nghĩa là gì|làm sao để)\b)/i,
    ];

    return offTopicPatterns.some((pattern) => pattern.test(normalized));
  }

  private buildSessionCacheKey(sessionId: string): string {
    return `/chat-assistant/sessions/${sessionId}`;
  }

  private buildPendingCartCacheKey(sessionId: string): string {
    return `/chat-assistant/pending-cart/${sessionId}`;
  }

  private buildLastSuggestedCacheKey(sessionId: string): string {
    return `/chat-assistant/last-suggested/${sessionId}`;
  }

  private buildPendingQuestionCacheKey(sessionId: string): string {
    return `/chat-assistant/pending-question/${sessionId}`;
  }
}
