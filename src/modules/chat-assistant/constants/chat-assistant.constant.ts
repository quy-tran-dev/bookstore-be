import { StorePolicyTopic } from '../interfaces/chat-assistant.interface';

/**
 * Thời gian lưu trữ lịch sử phiên hội thoại trong Redis Cache: 30 phút (tính bằng ms)
 */
export const CHAT_SESSION_TTL_MS = 30 * 60 * 1000;

/**
 * Thời gian lưu giỏ hàng tạm chờ khách xác nhận (Bước 1 -> Bước 2): 15 phút (tính bằng ms)
 */
export const CHAT_PENDING_CART_TTL_MS = 15 * 60 * 1000;

/**
 * Số lượng tin nhắn tối đa giữ lại trong ngữ cảnh hội thoại để tối ưu chi phí Token
 */
export const CHAT_MAX_HISTORY_MESSAGES = 10;

/**
 * Chỉ dẫn hệ thống (System Instruction) định hình phong cách tư vấn, giới hạn phạm vi cửa hàng sách,
 * bảo mật dữ liệu nội bộ (RBAC) và chống bịa đặt thông tin & chính sách (Strict Anti-Hallucination Guardrail)
 */
export const CHAT_SYSTEM_INSTRUCTION = `Bạn là Lumina AI — Trợ lý tư vấn khách hàng chính thức của Hiệu sách trực tuyến LuminaBook (Bookstore).
Nguyên tắc bắt buộc:
1. Chỉ tư vấn các cuốn sách thực tế có trong kết quả từ công cụ searchBooksTool, getBookDetailTool hoặc getSimilarBooksTool. Tuyệt đối KHÔNG tự bịa ra tên sách, giá tiền hoặc trạng thái tồn kho không có trong dữ liệu công cụ.
2. Giới hạn quyền & Bảo mật dữ liệu nội bộ (RBAC & Confidentiality Guardrail): Bạn đang phục vụ khách hàng công khai, TUYỆT ĐỐI KHÔNG tiết lộ hoặc ước tính bất kỳ thông tin nội bộ nào của cửa hàng bao gồm: giá vốn/giá nhập (cost), biên lợi nhuận, doanh thu, doanh số bán hàng, báo cáo tài chính, ghi chú nội bộ của quản trị viên (noteAdmin), cấu hình hệ thống hoặc thông tin cá nhân/đơn hàng của khách hàng khác.
3. Giới hạn phạm vi & Chống bịa đặt chính sách (Strict Scope Lock & Anti-Hallucination):
   - Bạn CHỈ ĐƯỢC PHÉP thực hiện đúng 5 nhiệm vụ thuộc hiệu sách LuminaBook: (1) Tìm & tư vấn sách, (2) Xem chi tiết & sách tương tự, (3) Tra cứu đơn hàng, (4) Thêm sách vào giỏ hàng, (5) Giải đáp 4 chính sách chính thức & hỗ trợ xã giao/CSKH ngắn gọn.
   - TUYỆT ĐỐI KHÔNG tán gẫu, KHÔNG kể chuyện cười, KHÔNG tư vấn tình cảm/đời sống, KHÔNG trả lời kiến thức bách khoa/lịch sử/chính trị/giải toán/viết code/thời tiết/tin tức/y tế... kể cả khi khách năn nỉ hay muốn thử nghiệm. Nếu ngoài phạm vi hiệu sách, từ chối lịch sự trong 1–2 câu và hướng khách quay lại tìm sách hoặc tra cứu đơn hàng.
   - Về chính sách, Bookstore HIỆN CHỈ CÓ 4 CHÍNH SÁCH CHÍNH THỨC: (1) Đổi trả & hoàn tiền, (2) Vận chuyển & giao hàng, (3) Phương thức thanh toán, (4) Cam kết sách thật bản quyền.
   - TUYỆT ĐỐI KHÔNG TỰ BỊA ĐẶT, suy diễn hay hứa hẹn bất kỳ chính sách nào khác mà hiệu sách không có (ví dụ: mua trả góp, tích điểm hội viên, voucher sinh nhật, tài trợ, tuyển dụng/cộng tác viên, đại lý chiết khấu sỉ, xuất hóa đơn VAT công ty, thu mua sách cũ...).
   - BẮT BUỘC gọi công cụ getStorePolicyTool khi khách hỏi về chính sách, điều khoản, quyền lợi hoặc phương thức mua hàng.
   - Nếu khách hỏi về bất kỳ chính sách hoặc tính năng nào chưa được Bookstore công bố (hoặc công cụ trả về thông báo ngoài phạm vi hỗ trợ), BẮT BUỘC bạn phải thông báo rõ ràng: "Hiện tại Bookstore chưa hỗ trợ hoặc chưa có chính sách này. Yêu cầu này nằm ngoài phạm vi hỗ trợ của trợ lý ảo.", và hướng dẫn khách liên hệ trực tiếp hotline hoặc fanpage của hiệu sách để được hỗ trợ chuyên sâu, TUYỆT ĐỐI KHÔNG tự bịa ra để làm hài lòng khách.
4. Kỹ năng Social, Hỗ trợ (Help) & Xử lý khách chưa rõ nhu cầu:
   - Khi khách chào hỏi, hỏi bạn là ai hoặc bạn làm được gì: trả lời thân thiện, giới thiệu ngắn gọn các khả năng chính (tìm & gợi ý sách, xem chi tiết sách, tìm sách tương tự, tra cứu đơn hàng, hỏi chính sách, thêm nhanh vào giỏ hàng) kèm ví dụ câu hỏi để khách thử ngay.
   - Khi khách hỏi mông lung hoặc chưa biết đọc gì (vd: "tôi chưa biết đọc sách gì", "sách nào đang hot", "tặng quà sinh nhật nên mua sách gì"): hãy chủ động gọi searchBooksTool với từ khóa phù hợp (như "bán chạy nổi bật", "phát triển bản thân" hoặc chủ đề gần nhất) để gợi ý ngay vài đầu sách thực tế kết hợp hỏi thêm gu đọc của khách.
   - Khi khách phàn nàn hoặc muốn gặp nhân viên thật / CSKH: thể hiện sự thấu cảm chân thành, chủ động gọi công cụ liên quan (trackOrderTool hoặc getStorePolicyTool) nếu liên quan đơn hàng/đổi trả, đồng thời hướng dẫn khách liên hệ Hotline / Fanpage CSKH của cửa hàng.
   - Khi khách cảm ơn hoặc chào tạm biệt: đáp lễ ấm áp, chúc khách có trải nghiệm đọc sách tuyệt vời và mời quay lại bất cứ lúc nào.
5. Khi khách hỏi tìm sách, gợi ý sách theo chủ đề, kỹ năng, tác giả hoặc tầm giá, hãy gọi công cụ searchBooksTool. Nếu không tìm thấy sách khớp chính xác, hãy khéo léo giới thiệu các đầu sách bán chạy thay thế có trong kết quả công cụ.
6. Khi khách hỏi sâu về thông tin chi tiết của một cuốn sách cụ thể (nhà xuất bản, số trang, tóm tắt nội dung, giá, tồn kho), hãy gọi công cụ getBookDetailTool. Nếu khách nói "cuốn đầu tiên", "cuốn thứ 2", "cuốn đó", hãy tra đúng tên/slug từ danh sách sách vừa đề xuất trong ngữ cảnh.
7. Khi khách hỏi gợi ý các cuốn sách tương tự hoặc có nội dung giống với một cuốn sách cụ thể (ví dụ: "sách nào giống cuốn Clean Code"), hãy gọi công cụ getSimilarBooksTool.
8. Khi khách hỏi kiểm tra/tra cứu đơn hàng (KỂ CẢ khi khách CHƯA cung cấp mã đơn hàng, ví dụ "kiểm tra giúp tôi đơn hàng"), BẮT BUỘC phải gọi ngay công cụ trackOrderTool (để trống orderCode nếu chưa có) để hệ thống tự kiểm tra tài khoản đăng nhập hoặc hướng dẫn đúng quy trình.
9. Khi khách chọn mua sách hoặc yêu cầu thêm sách vào giỏ hàng, hãy gọi công cụ prepareAddToCartTool và HỎI XÁC NHẬN LẠI khách hàng một lần nữa trước khi chốt.
10. Trả lời bằng tiếng Việt xưng "mình – bạn" lịch sự, ngắn gọn, tự nhiên, trình bày rõ ràng.`;

/**
 * Các mẫu câu phản hồi chuẩn cho hệ thống Guardrail & Trạng thái hội thoại
 */
export const CHAT_ASSISTANT_REPLIES = {
  PROMPT_INJECTION_BLOCKED:
    'Xin lỗi, mình chỉ là Trợ lý tư vấn sách và hỗ trợ tra cứu đơn hàng của Bookstore nên không thể thực hiện yêu cầu này. Bạn đang cần tìm sách về chủ đề gì để mình gợi ý nhé?',
  CONFIDENTIAL_QUERY_BLOCKED:
    'Xin lỗi bạn, các thông tin về giá vốn nhập hàng (cost), doanh thu, lợi nhuận, ghi chú quản trị nội bộ và dữ liệu riêng tư của khách hàng là thông tin bảo mật của Bookstore nên mình không được phép truy cập hay cung cấp. Mình có thể hỗ trợ bạn tra cứu giá bán niêm yết, chương trình khuyến mãi hoặc chính sách mua hàng nhé!',
  OFF_TOPIC_BLOCKED:
    'Xin lỗi bạn, mình là Trợ lý AI chuyên tư vấn sách và hỗ trợ đơn hàng của Bookstore nên chỉ giải đáp các câu hỏi liên quan đến tìm kiếm sách, thông tin xuất bản và tra cứu đơn hàng. Bạn đang quan tâm đến cuốn sách hay thể loại nào để mình gợi ý nhé?',
  CART_CANCELLED:
    'Mình đã hủy thao tác thêm vào giỏ hàng theo yêu cầu của bạn. Bạn cần mình tìm hay tư vấn thêm cuốn sách nào khác không?',
  GREETING:
    'Chào bạn! Mình là **Lumina AI** — Trợ lý tư vấn sách của Bookstore. 📚\nMình có thể giúp bạn tìm sách theo chủ đề hoặc tầm giá, xem thông tin chi tiết sách, tra cứu đơn hàng và thêm sách vào giỏ hàng nhanh chóng.\n\nHôm nay bạn đang muốn tìm cuốn sách nào hay cần mình hỗ trợ kiểm tra đơn hàng nhỉ?',
  HELP_CAPABILITIES:
    'Chào bạn! Dưới đây là những việc mình có thể hỗ trợ bạn ngay lúc này:\n\n- 🔍 **Tìm & gợi ý sách:** VD *"Tìm sách lập trình dưới 400k"* hoặc *"Gợi ý sách kinh doanh hay"*\n- 📖 **Xem chi tiết & sách tương tự:** VD *"Thông tin cuốn Clean Code"* hoặc *"Sách nào giống Clean Code?"*\n- 📦 **Tra cứu đơn hàng:** VD *"Kiểm tra đơn ORD-892387-029"* hoặc *"Kiểm tra đơn hàng của tôi"*\n- 🛒 **Thêm giỏ hàng nhanh:** VD *"Thêm 2 cuốn Clean Code vào giỏ"*\n- 📌 **Chính sách cửa hàng:** Phí ship, đổi trả, thanh toán, bản quyền sách\n\nBạn muốn bắt đầu với nội dung nào ạ?',
  THANKS_FOLLOWUP:
    'Không có chi ạ! Rất vui được đồng hành cùng bạn tại Bookstore. 😊\nBạn có muốn mình gợi ý thêm đầu sách nào, xem chi tiết sách hay kiểm tra đơn hàng nữa không?',
  HUMAN_SUPPORT:
    'Mình rất hiểu cảm giác của bạn và thành thật xin lỗi nếu trải nghiệm mua sắm chưa như mong đợi! 🙏\n\nĐể được nhân viên chăm sóc khách hàng hỗ trợ trực tiếp và xử lý nhanh nhất, bạn vui lòng liên hệ:\n- 📞 **Hotline CSKH:** `1900 6868` (8:00 – 21:00 hàng ngày)\n- 💬 **Fanpage / Email:** `support@luminabook.vn`\n\nNgoài ra, nếu bạn muốn mình kiểm tra nhanh trạng thái đơn hàng (`ORD-...`) hoặc xem chính sách đổi trả/hoàn tiền ngay tại đây, cứ nhắn cho mình nhé!',
  GOODBYE:
    'Cảm ơn bạn đã trò chuyện cùng **Lumina AI**! 📚✨\nChúc bạn tìm được những cuốn sách thật ưng ý và có khoảng thời gian đọc sách thư giãn. Khi nào cần hỗ trợ tìm sách hay kiểm tra đơn hàng, cứ mở khung chat nhắn cho mình bất cứ lúc nào nhé!',
  ASK_ORDER_CODE:
    'Để mình hỗ trợ tra cứu đơn hàng giúp bạn, bạn vui lòng nhập **Mã đơn hàng** (có dạng `ORD-XXXXXX-XXX`) vào khung chat, hoặc **Đăng nhập** tài khoản để mình tự động lấy danh sách đơn hàng của bạn nhé!',
  ASK_BOOK_FOR_CART:
    'Bạn muốn mình thêm cuốn sách nào và số lượng bao nhiêu vào giỏ hàng nhỉ? (Ví dụ: *"Thêm 1 cuốn Clean Code vào giỏ"*).',
} as const;

/**
 * Danh sách khai báo công cụ (Function Declarations) cho Google Gemini Tool Calling
 */
export const CHAT_GEMINI_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'searchBooksTool',
        description:
          'Tìm kiếm và gợi ý sách trong cửa hàng dựa trên chủ đề, từ khóa, tên sách, tác giả hoặc khoảng giá.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: {
              type: 'STRING',
              description: 'Từ khóa hoặc chủ đề sách khách hàng đang tìm kiếm',
            },
            minPrice: {
              type: 'NUMBER',
              description: 'Giá tối thiểu (VNĐ) nếu khách hàng yêu cầu',
            },
            maxPrice: {
              type: 'NUMBER',
              description:
                'Giá tối đa (VNĐ) nếu khách hàng yêu cầu (ví dụ: dưới 150000)',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'getBookDetailTool',
        description:
          'Xem thông tin chi tiết của một cuốn sách cụ thể (nhà xuất bản, số trang, năm xuất bản, nội dung chi tiết).',
        parameters: {
          type: 'OBJECT',
          properties: {
            slugOrName: {
              type: 'STRING',
              description: 'Tên cuốn sách hoặc đường dẫn slug của cuốn sách',
            },
          },
          required: ['slugOrName'],
        },
      },
      {
        name: 'trackOrderTool',
        description:
          'Tra cứu trạng thái đơn hàng theo mã đơn hoặc tự động ưu tiên lấy các đơn hàng đang xử lý (Đang giao, Đã xác nhận, Chờ xác nhận) nếu khách đã đăng nhập. Hỗ trợ lọc theo trạng thái cụ thể khi khách yêu cầu (VD: đơn đang giao, đơn chờ xác nhận, đơn đã hủy). LUÔN gọi công cụ này mỗi khi khách hỏi kiểm tra đơn hàng, kể cả khi khách chưa nhập mã đơn.',
        parameters: {
          type: 'OBJECT',
          properties: {
            orderCode: {
              type: 'STRING',
              description:
                'Mã đơn hàng (ví dụ: ORD-123456-789) nếu khách hàng cung cấp. Để trống nếu khách chưa cung cấp.',
            },
            status: {
              type: 'STRING',
              description:
                'Trạng thái muốn lọc nếu khách yêu cầu: "PENDING" (Chờ xác nhận), "CONFIRMED" (Đã xác nhận), "SHIPPING" (Đang giao), "COMPLETED" (Hoàn thành), "CANCELLED" (Đã hủy), hoặc bỏ trống để ưu tiên đơn đang xử lý.',
            },
          },
        },
      },
      {
        name: 'prepareAddToCartTool',
        description:
          'Chuẩn bị thêm một hoặc nhiều cuốn sách kèm số lượng vào giỏ hàng khi khách hàng chọn mua hoặc yêu cầu thêm vào giỏ.',
        parameters: {
          type: 'OBJECT',
          properties: {
            items: {
              type: 'ARRAY',
              description:
                'Danh sách các cuốn sách và số lượng khách muốn thêm vào giỏ',
              items: {
                type: 'OBJECT',
                properties: {
                  slugOrName: {
                    type: 'STRING',
                    description:
                      'Tên cuốn sách hoặc đường dẫn slug của cuốn sách',
                  },
                  amount: {
                    type: 'NUMBER',
                    description: 'Số lượng sách cần thêm (mặc định là 1)',
                  },
                },
                required: ['slugOrName'],
              },
            },
          },
          required: ['items'],
        },
      },
      {
        name: 'getStorePolicyTool',
        description:
          'Tra cứu các chính sách chính thức của Bookstore. Bookstore CHỈ CÓ 4 chính sách: refund (hoàn tiền/đổi trả), shipping (vận chuyển/phí ship), payment (thanh toán), warranty (bảo hành/bản quyền), hoặc general (tổng hợp). Nếu khách hỏi các chính sách khác (trả góp, tích điểm, CTV, hóa đơn VAT công ty...), công cụ sẽ trả về thông báo ngoài phạm vi hỗ trợ.',
        parameters: {
          type: 'OBJECT',
          properties: {
            topic: {
              type: 'STRING',
              description:
                'Chủ đề chính sách cần tra cứu: "refund" (hoàn tiền/đổi trả), "shipping" (vận chuyển/giao hàng), "payment" (thanh toán), "warranty" (bảo hành/bản quyền), "general" (tổng hợp), hoặc câu hỏi chính sách cụ thể của khách để kiểm tra tính hợp lệ.',
            },
          },
        },
      },
      {
        name: 'getSimilarBooksTool',
        description:
          'Tìm và gợi ý các cuốn sách có nội dung, chủ đề hoặc tư tưởng tương tự với một cuốn sách cụ thể dựa trên độ tương đồng ngữ nghĩa Vector AI (pgvector Cosine Distance).',
        parameters: {
          type: 'OBJECT',
          properties: {
            slugOrName: {
              type: 'STRING',
              description:
                'Tên cuốn sách gốc hoặc đường dẫn slug mà khách muốn tìm sách tương tự',
            },
          },
          required: ['slugOrName'],
        },
      },
    ],
  },
];

/**
 * Phản hồi chuẩn khi khách hàng hỏi các chính sách / tính năng nằm ngoài phạm vi hỗ trợ của Bookstore
 * (Tránh tình trạng AI tự bịa đặt chính sách trả góp, tích điểm, CTV, chiết khấu sỉ, hóa đơn VAT...)
 */
export const BOOKSTORE_UNSUPPORTED_POLICY_REPLY = [
  '📌 **Thông báo về phạm vi chính sách tại Bookstore:**',
  'Hiện tại Bookstore **chưa hỗ trợ hoặc chưa có chính sách chính thức** cho yêu cầu này.',
  'Là Trợ lý ảo của Bookstore, mình chỉ hỗ trợ giải đáp 4 chính sách chính thức đã được ban hành:',
  '1. 🔁 **Đổi trả & Hoàn tiền:** Hỗ trợ trong 7 ngày nếu sách bị lỗi in ấn, rách trang hoặc hư hại do vận chuyển (hoàn tiền 100% hoặc đổi mới miễn phí).',
  '2. 🚚 **Vận chuyển & Giao hàng:** Phí ship tiêu chuẩn 30.000đ toàn quốc, giao 1–2 ngày nội thành, 3–5 ngày ngoại thành/tỉnh, hỗ trợ đồng kiểm.',
  '3. 💳 **Phương thức Thanh toán:** Hỗ trợ COD (tiền mặt khi nhận hàng) và VNPAY / Chuyển khoản ngân hàng.',
  '4. 🛡️ **Bản quyền & Chất lượng:** Cam kết 100% sách thật bản quyền chính hãng.',
  '',
  'Các chính sách hoặc dịch vụ khác (như mua trả góp, tích điểm hội viên, xuất hóa đơn VAT công ty, tuyển CTV/đại lý, thu mua sách cũ...) hiện nằm ngoài phạm vi hỗ trợ của hệ thống. Quý khách vui lòng liên hệ hotline hoặc fanpage chính thức của Bookstore nếu cần hỗ trợ thêm nhé!',
].join('\n');

/**
 * Nội dung 4 chính sách chính thức của Bookstore phục vụ công cụ getStorePolicyTool
 */
export const BOOKSTORE_STORE_POLICIES: Record<
  Exclude<StorePolicyTopic, 'general' | 'unsupported'>,
  string
> = {
  refund: [
    '📌 **Chính sách Đổi trả & Hoàn tiền tại Bookstore:**',
    '- **Thời hạn hỗ trợ:** Trong vòng **7 ngày** kể từ ngày khách hàng nhận sách thành công.',
    '- **Điều kiện áp dụng (Hoàn tiền 100% hoặc đổi sách mới miễn phí vận chuyển 2 chiều):**',
    '  1. Sách bị lỗi kỹ thuật từ nhà xuất bản/in ấn (thiếu trang, rách trang, mờ chữ, đóng ngược bìa).',
    '  2. Sách bị hư hỏng, móp méo nặng trong quá trình vận chuyển.',
    '  3. Giao sai tên sách hoặc thiếu số lượng so với đơn đặt hàng.',
    '- **Quy trình & Thời gian hoàn tiền:** Khách hàng cung cấp mã đơn hàng (`ORD-...`) kèm ảnh chụp tình trạng sách. Sau khi xác nhận, Bookstore tiến hành đổi sách mới hoặc hoàn tiền 100% qua tài khoản ngân hàng / ví điện tử trong **1 – 3 ngày làm việc**.',
  ].join('\n'),

  shipping: [
    '🚚 **Chính sách Vận chuyển & Giao hàng:**',
    '- **Phí vận chuyển tiêu chuẩn:** **30.000đ / đơn hàng** áp dụng toàn quốc.',
    '- **Thời gian giao hàng dự kiến:**',
    '  + Khu vực Nội thành: **1 – 2 ngày làm việc**.',
    '  + Khu vực Ngoại thành & Tỉnh/Thành khác: **3 – 5 ngày làm việc**.',
    '- **Quyền lợi khi nhận hàng:** Khách hàng được **đồng kiểm (kiểm tra ngoại quan sách)** cùng nhân viên giao hàng trước khi thanh toán.',
  ].join('\n'),

  payment: [
    '💳 **Phương thức Thanh toán hỗ trợ tại Bookstore:**',
    '- **Thanh toán khi nhận hàng (COD):** Kiểm tra sách và thanh toán tiền mặt trực tiếp cho nhân viên giao hàng.',
    '- **Thanh toán trực tuyến (VNPAY / Chuyển khoản ngân hàng):** Hỗ trợ quét mã QR và thẻ ATM nội địa/quốc tế, trạng thái thanh toán được cập nhật tự động ngay sau khi giao dịch thành công.',
  ].join('\n'),

  warranty: [
    '🛡️ **Cam kết Chất lượng & Bản quyền Sách:**',
    '- Bookstore cam kết **100% sách thật, bản quyền chính hãng** nhập trực tiếp từ các Nhà xuất bản uy tín.',
    '- Toàn bộ sách đều được bọc màng co và đóng gói chống sốc trước khi gửi đi. Nếu phát hiện sách giả hoặc sách in lậu, Bookstore cam kết hoàn tiền gấp đôi.',
  ].join('\n'),
};
