export type BenchmarkSplit = 'DEV' | 'TEST';

export interface BenchmarkQueryItem {
  id: number;
  query: string;
  group: 'G1_EXACT' | 'G2_SEMANTIC' | 'G3_TYPO' | 'G4_NEGATIVE' | 'G5_LEXICAL_EDGE';
  /**
   * Phân tập thực nghiệm theo chuẩn khoa học (tránh overfitting / data leakage):
   * - DEV (25 câu): Tập điều chỉnh tham số (Tuning alpha, threshold, minScore)
   * - TEST (25 câu): Tập kiểm thử độc lập (Đánh giá khách quan Pure FTS vs Pure AI vs Hybrid)
   */
  split: BenchmarkSplit;
  description: string;
  expectedTitles: string[];
  /**
   * Thang điểm mức độ liên quan đa cấp (Graded Relevance) phục vụ tính toán NDCG@K, MRR@K, Precision@K, Recall@K:
   * - 3: Sách mục tiêu chính xác tuyệt đối (Exact Target Book)
   * - 2: Sách rất liên quan, giải quyết trực tiếp nhu cầu tìm kiếm (Highly Relevant)
   * - 1: Sách liên quan bổ trợ cùng lĩnh vực (Partially Relevant)
   */
  gradedRelevance?: Record<string, number>;
  mustNotMatch?: boolean;
}

/**
 * BỘ KỊCH BẢN KIỂM THỬ THỰC NGHIỆM CHUẨN HÓA (50 TEST CASES: 25 DEV / 25 TEST)
 * -------------------------------------------------------------------
 * Phân bổ cân bằng trên cả 2 tập DEV (25 câu) & TEST (25 câu) theo 5 nhóm hành vi:
 * - G1_EXACT (10 câu: 5 DEV / 5 TEST): Tìm đích danh tựa sách kinh điển
 * - G2_SEMANTIC (14 câu: 7 DEV / 7 TEST): Tìm theo nhu cầu tự nhiên, ý niệm, ngữ cảnh
 * - G3_TYPO (10 câu: 5 DEV / 5 TEST): Tìm kiếm tiếng Việt không dấu / bỏ dấu
 * - G4_NEGATIVE (6 câu: 3 DEV / 3 TEST): Từ khóa rác ngoài danh mục nhà sách (kiểm tra Gatekeeper TNR)
 * - G5_LEXICAL_EDGE (10 câu: 5 DEV / 5 TEST): Số tập (Volume 2, Tập 2) & từ viết tắt kỹ thuật OOV (DDIA, DDD, CLRS, SRE, GTD)
 */
export const BENCHMARK_QUERIES: BenchmarkQueryItem[] = [
  // =========================================================================
  // G1: EXACT MATCH (10 câu: 5 DEV / 5 TEST)
  // =========================================================================
  {
    id: 1,
    query: 'Clean Code',
    group: 'G1_EXACT',
    split: 'DEV',
    description: 'Tìm chính xác tựa sách Lập trình Clean Code',
    expectedTitles: ['Clean Code - Mã Sạch', 'The Clean Coder'],
    gradedRelevance: {
      'Clean Code - Mã Sạch': 3,
      'The Clean Coder': 2,
      'Refactoring - Cải Thiện Thiết Kế Mã Nguồn Hiện Có': 1,
    },
  },
  {
    id: 2,
    query: 'Đắc Nhân Tâm',
    group: 'G1_EXACT',
    split: 'DEV',
    description: 'Tìm chính xác sách Kỹ năng Đắc Nhân Tâm',
    expectedTitles: ['Đắc Nhân Tâm'],
    gradedRelevance: {
      'Đắc Nhân Tâm': 3,
      'Quẳng Gánh Lo Đi Và Vui Sống': 1,
    },
  },
  {
    id: 3,
    query: 'Nhà Giả Kim',
    group: 'G1_EXACT',
    split: 'DEV',
    description: 'Tìm chính xác tiểu thuyết kinh điển Nhà Giả Kim',
    expectedTitles: ['Nhà Giả Kim (The Alchemist)'],
    gradedRelevance: {
      'Nhà Giả Kim (The Alchemist)': 3,
      'Hoàng Tử Bé (Le Petit Prince)': 1,
    },
  },
  {
    id: 13,
    query: 'Harry Potter và Hòn Đá Phù Thủy',
    group: 'G1_EXACT',
    split: 'DEV',
    description: 'Tìm chính xác tập 1 bộ tiểu thuyết giả tưởng Harry Potter',
    expectedTitles: [
      'Harry Potter và Hòn Đá Phù Thủy',
      'Harry Potter và Phòng Chứa Bí Mật',
    ],
    gradedRelevance: {
      'Harry Potter và Hòn Đá Phù Thủy': 3,
      'Harry Potter và Phòng Chứa Bí Mật': 2,
      'Harry Potter và Tên Tù Nhân Ngục Azkaban': 1,
    },
  },
  {
    id: 14,
    query: 'Tâm Lý Học Về Tiền',
    group: 'G1_EXACT',
    split: 'DEV',
    description: 'Tìm chính xác sách tài chính cá nhân Tâm Lý Học Về Tiền',
    expectedTitles: [
      'Tâm Lý Học Về Tiền (The Psychology of Money)',
      'The Psychology of Money',
    ],
    gradedRelevance: {
      'Tâm Lý Học Về Tiền (The Psychology of Money)': 3,
      'The Psychology of Money': 2,
      'Rich Dad Poor Dad': 1,
    },
  },
  {
    id: 15,
    query: 'System Design Interview',
    group: 'G1_EXACT',
    split: 'TEST',
    description: 'Tìm chính xác sách phỏng vấn thiết kế hệ thống',
    expectedTitles: [
      "System Design Interview – An Insider's Guide (Volume 1)",
      "System Design Interview – An Insider's Guide (Volume 2)",
    ],
    gradedRelevance: {
      "System Design Interview – An Insider's Guide (Volume 1)": 3,
      "System Design Interview – An Insider's Guide (Volume 2)": 3,
      'Designing Data-Intensive Applications (DDIA)': 2,
    },
  },
  {
    id: 31,
    query: 'Atomic Habits',
    group: 'G1_EXACT',
    split: 'TEST',
    description: 'Tìm chính xác sách kỹ năng Atomic Habits',
    expectedTitles: ['Atomic Habits (Thay Đổi Tí Hon Hiệu Quả To Lớn)'],
    gradedRelevance: {
      'Atomic Habits (Thay Đổi Tí Hon Hiệu Quả To Lớn)': 3,
      '7 Thói Quen Để Thành Đạt': 1,
    },
  },
  {
    id: 32,
    query: 'Bố Già',
    group: 'G1_EXACT',
    split: 'TEST',
    description: 'Tìm chính xác tiểu thuyết kinh điển Bố Già (The Godfather)',
    expectedTitles: ['Bố Già (The Godfather)'],
    gradedRelevance: {
      'Bố Già (The Godfather)': 3,
    },
  },
  {
    id: 33,
    query: 'Deep Work',
    group: 'G1_EXACT',
    split: 'TEST',
    description: 'Tìm chính xác sách hiệu suất Deep Work - Làm Việc Sâu',
    expectedTitles: ['Deep Work - Làm Việc Sâu'],
    gradedRelevance: {
      'Deep Work - Làm Việc Sâu': 3,
      'Tuần Làm Việc 4 Giờ': 1,
    },
  },
  {
    id: 34,
    query: 'Rừng Na Uy',
    group: 'G1_EXACT',
    split: 'TEST',
    description: 'Tìm chính xác tiểu thuyết Rừng Na Uy (Norwegian Wood)',
    expectedTitles: ['Rừng Na Uy (Norwegian Wood)'],
    gradedRelevance: {
      'Rừng Na Uy (Norwegian Wood)': 3,
    },
  },

  // =========================================================================
  // G2: SEMANTIC / INTENT SEARCH (8 câu) - Tìm theo nhu cầu/ý nghĩa người đọc
  // Kỳ vọng: Cosine Distance (<=>) giữ góc ngữ nghĩa mượt mà kết hợp FTS (|) mở rộng độ phủ
  // =========================================================================
  {
    id: 4,
    query: 'sách dạy viết mã nguồn sạch dễ bảo trì',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu viết code sạch trong lập trình phần mềm',
    expectedTitles: [
      'Clean Code - Mã Sạch',
      'Refactoring - Cải Thiện Thiết Kế Mã Nguồn Hiện Có',
      'Code Complete (Tập 2)',
    ],
    gradedRelevance: {
      'Clean Code - Mã Sạch': 3,
      'Refactoring - Cải Thiện Thiết Kế Mã Nguồn Hiện Có': 2,
      'Code Complete (Tập 2)': 2,
      'The Clean Coder': 1,
    },
  },
  {
    id: 5,
    query: 'cách rèn luyện thói quen tốt và kỷ luật bản thân',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu phát triển bản thân, thay đổi thói quen và rèn kỷ luật',
    expectedTitles: [
      'Atomic Habits (Thay Đổi Tí Hon Hiệu Quả To Lớn)',
      '7 Thói Quen Để Thành Đạt',
      'Kỷ Luật Tự Do (Discipline Equals Freedom)',
      'Deep Work - Làm Việc Sâu',
    ],
    gradedRelevance: {
      'Atomic Habits (Thay Đổi Tí Hon Hiệu Quả To Lớn)': 3,
      'Kỷ Luật Tự Do (Discipline Equals Freedom)': 3,
      '7 Thói Quen Để Thành Đạt': 2,
      'Deep Work - Làm Việc Sâu': 1,
    },
  },
  {
    id: 6,
    query: 'chiến lược khởi nghiệp kinh doanh ít rủi ro',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu khởi nghiệp, vận hành doanh nghiệp tinh gọn',
    expectedTitles: [
      'Khởi Nghiệp Tinh Gọn (The Lean Startup)',
      'Tạo Lập Mô Hình Kinh Doanh (Business Model Generation)',
      'Chiến Lược Đại Dương Xanh',
      'Từ Tốt Đến Vĩ Đại',
    ],
    gradedRelevance: {
      'Khởi Nghiệp Tinh Gọn (The Lean Startup)': 3,
      'Tạo Lập Mô Hình Kinh Doanh (Business Model Generation)': 2,
      'Chiến Lược Đại Dương Xanh': 2,
      'Từ Tốt Đến Vĩ Đại': 1,
    },
  },
  {
    id: 7,
    query: 'tiểu thuyết trinh thám phá án ly kỳ gay cấn',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu giải trí tìm đọc truyện trinh thám vụ án bí ẩn',
    expectedTitles: [
      'Sherlock Holmes: Toàn Tập (Tập 1)',
      'Sherlock Holmes: Toàn Tập (Tập 2)',
      'Phía Sau Nghi Can X',
      'Án Mạng Trên Chuyến Tàu Tốc Hành Phương Đông',
      'Và Rồi Không Còn Ai (And Then There Were None)',
    ],
    gradedRelevance: {
      'Sherlock Holmes: Toàn Tập (Tập 1)': 3,
      'Phía Sau Nghi Can X': 3,
      'Án Mạng Trên Chuyến Tàu Tốc Hành Phương Đông': 2,
      'Và Rồi Không Còn Ai (And Then There Were None)': 2,
      'Sherlock Holmes: Toàn Tập (Tập 2)': 2,
    },
  },
  {
    id: 16,
    query: 'sách hướng dẫn học trí tuệ nhân tạo và mạng nơ ron học sâu',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu tìm hiểu AI, Machine Learning và Deep Learning',
    expectedTitles: [
      'Deep Learning (Trí Tuệ Nhân Tạo Chuyên Sâu)',
      'Hands-On Machine Learning with Scikit-Learn, Keras, and TensorFlow',
      'Học Machine Learning Từ Con Số',
    ],
    gradedRelevance: {
      'Deep Learning (Trí Tuệ Nhân Tạo Chuyên Sâu)': 3,
      'Hands-On Machine Learning with Scikit-Learn, Keras, and TensorFlow': 3,
      'Học Machine Learning Từ Con Số': 2,
      'Deep Learning': 2,
    },
  },
  {
    id: 17,
    query: 'làm sao để bớt lo âu căng thẳng và sống an nhiên ở hiện tại',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu chữa lành tâm lý, giảm stress và thực hành chánh niệm',
    expectedTitles: [
      'Quẳng Gánh Lo Đi Và Vui Sống',
      'Sức Mạnh Của Hiện Tại (The Power of Now)',
      'Chủ Nghĩa Khắc Kỷ (Stoicism)',
    ],
    gradedRelevance: {
      'Quẳng Gánh Lo Đi Và Vui Sống': 3,
      'Sức Mạnh Của Hiện Tại (The Power of Now)': 3,
      'Chủ Nghĩa Khắc Kỷ (Stoicism)': 2,
      'Tìm Lại Chính Mình (Search Inside Yourself)': 2,
    },
  },
  {
    id: 18,
    query: 'kiến trúc phân rã hệ thống phần mềm lớn thành các dịch vụ nhỏ độc lập',
    group: 'G2_SEMANTIC',
    split: 'DEV',
    description: 'Nhu cầu thiết kế hệ thống phân tán và Microservices',
    expectedTitles: [
      'Building Microservices',
      'Monolith to Microservices',
      'Clean Architecture',
    ],
    gradedRelevance: {
      'Building Microservices': 3,
      'Monolith to Microservices': 3,
      'Clean Architecture': 2,
      'Domain-Driven Design (DDD): Tác Động Vào Lõi Phần Mềm': 2,
    },
  },
  {
    id: 19,
    query: 'nghệ thuật đàm phán thuyết phục khách hàng và tâm lý bán hàng',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu nâng cao kỹ năng giao tiếp, thuyết phục và chốt sale',
    expectedTitles: [
      'Những Đòn Tâm Lý Trong Thuyết Phục (Influence)',
      'Bí Quyết Giao Tiếp Thuyết Phục',
      'Never Split the Difference',
    ],
    gradedRelevance: {
      'Những Đòn Tâm Lý Trong Thuyết Phục (Influence)': 3,
      'Bí Quyết Giao Tiếp Thuyết Phục': 3,
      'Never Split the Difference': 2,
      'Nghệ Thuật Bán Hàng Cho Người Giàu': 2,
    },
  },
  {
    id: 35,
    query: 'xây dựng giao diện web hiện đại với React và JavaScript',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu lập trình Frontend React và JavaScript',
    expectedTitles: [
      'Learning React: Modern Patterns for Developing React Apps',
      'Eloquent JavaScript (Phiên Bản 3)',
      'Thiết Kế Web Hiện Đại Với HTML5 & CSS3',
    ],
    gradedRelevance: {
      'Learning React: Modern Patterns for Developing React Apps': 3,
      'Eloquent JavaScript (Phiên Bản 3)': 2,
      'JavaScript & JQuery: Interactive Front-End Development': 2,
      'Thiết Kế Web Hiện Đại Với HTML5 & CSS3': 1,
    },
  },
  {
    id: 36,
    query: 'triển khai đóng gói ứng dụng bằng container Docker và Kubernetes',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu học DevOps, Docker và điều phối container Kubernetes',
    expectedTitles: ['Docker Deep Dive', 'Kubernetes Up & Running', 'The DevOps Handbook'],
    gradedRelevance: {
      'Docker Deep Dive': 3,
      'Kubernetes Up & Running': 3,
      'The DevOps Handbook': 2,
      'Continuous Delivery': 1,
    },
  },
  {
    id: 37,
    query: 'luyện tập thuật toán và chuẩn bị phỏng vấn lập trình',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu ôn luyện cấu trúc dữ liệu, giải thuật cho phỏng vấn kỹ sư phần mềm',
    expectedTitles: [
      'Cracking the Coding Interview',
      'Grokking Algorithms - Thuật Toán Trực Quan',
      'Introduction to Algorithms (CLRS)',
      'Elements of Programming Interviews (EPI)',
    ],
    gradedRelevance: {
      'Cracking the Coding Interview': 3,
      'Elements of Programming Interviews (EPI)': 3,
      'Grokking Algorithms - Thuật Toán Trực Quan': 2,
      'Introduction to Algorithms (CLRS)': 2,
    },
  },
  {
    id: 38,
    query: 'làm chủ cơ sở dữ liệu và ngôn ngữ truy vấn SQL',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu học thiết kế và tối ưu truy vấn cơ sở dữ liệu SQL',
    expectedTitles: [
      'Làm Chủ SQL Và Cơ Sở Dữ Liệu',
      'Designing Data-Intensive Applications (DDIA)',
    ],
    gradedRelevance: {
      'Làm Chủ SQL Và Cơ Sở Dữ Liệu': 3,
      'Designing Data-Intensive Applications (DDIA)': 2,
    },
  },
  {
    id: 39,
    query: 'chiến lược tiếp thị kỹ thuật số và bán hàng trực tuyến',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu học Marketing số, phễu bán hàng và bán hàng online',
    expectedTitles: [
      'Tiếp Thị 4.0 (Marketing 4.0)',
      'Marketing 5.0: Công Nghệ Vị Nhân Sinh',
      'Bán Hàng Trực Tuyến Thành Công',
      'Tối Ưu Hóa Phễu Bán Hàng (DotCom Secrets)',
    ],
    gradedRelevance: {
      'Tiếp Thị 4.0 (Marketing 4.0)': 3,
      'Marketing 5.0: Công Nghệ Vị Nhân Sinh': 3,
      'Bán Hàng Trực Tuyến Thành Công': 2,
      'Tối Ưu Hóa Phễu Bán Hàng (DotCom Secrets)': 2,
    },
  },
  {
    id: 40,
    query: 'tập trung làm việc sâu không bị xao nhãng nâng cao hiệu suất',
    group: 'G2_SEMANTIC',
    split: 'TEST',
    description: 'Nhu cầu rèn luyện khả năng tập trung cao độ và quản lý thời gian',
    expectedTitles: [
      'Deep Work - Làm Việc Sâu',
      'Bí Mật Của Phút 60 (Getting Things Done - GTD)',
      'Tuần Làm Việc 4 Giờ',
    ],
    gradedRelevance: {
      'Deep Work - Làm Việc Sâu': 3,
      'Bí Mật Của Phút 60 (Getting Things Done - GTD)': 2,
      'Tuần Làm Việc 4 Giờ': 2,
    },
  },

  // =========================================================================
  // G3: TIẾNG VIỆT KHÔNG DẤU / BỎ DẤU (6 câu) - Người dùng gõ nhanh bỏ dấu tiếng Việt
  // Kỳ vọng: AI bù trừ không gian vector khi FTS bị gãy mặt chữ
  // =========================================================================
  {
    id: 8,
    query: 'clean code ma sach',
    group: 'G3_TYPO',
    split: 'DEV',
    description: 'Tìm tên sách Clean Code tiếng Việt không dấu',
    expectedTitles: ['Clean Code - Mã Sạch'],
    gradedRelevance: {
      'Clean Code - Mã Sạch': 3,
      'The Clean Coder': 1,
    },
  },
  {
    id: 9,
    query: 'dac nhan tam dale carnegie',
    group: 'G3_TYPO',
    split: 'DEV',
    description: 'Tìm sách Đắc Nhân Tâm không dấu kèm tác giả',
    expectedTitles: ['Đắc Nhân Tâm'],
    gradedRelevance: {
      'Đắc Nhân Tâm': 3,
    },
  },
  {
    id: 10,
    query: 'nha gia kim paulo coelho',
    group: 'G3_TYPO',
    split: 'DEV',
    description: 'Tìm tiểu thuyết Nhà Giả Kim không dấu kèm tác giả',
    expectedTitles: ['Nhà Giả Kim (The Alchemist)'],
    gradedRelevance: {
      'Nhà Giả Kim (The Alchemist)': 3,
    },
  },
  {
    id: 20,
    query: 'tu duy nhanh va cham daniel kahneman',
    group: 'G3_TYPO',
    split: 'DEV',
    description: 'Tìm sách Tư Duy Nhanh Và Chậm gõ không dấu',
    expectedTitles: [
      'Tư Duy Nhanh Và Chậm (Thinking, Fast and Slow)',
      'Thinking, Fast and Slow',
    ],
    gradedRelevance: {
      'Tư Duy Nhanh Và Chậm (Thinking, Fast and Slow)': 3,
      'Thinking, Fast and Slow': 2,
    },
  },
  {
    id: 21,
    query: 'sherlock holmes tham tu pha an',
    group: 'G3_TYPO',
    split: 'DEV',
    description: 'Tìm truyện trinh thám Sherlock Holmes gõ không dấu',
    expectedTitles: [
      'Sherlock Holmes: Toàn Tập (Tập 1)',
      'Sherlock Holmes: Toàn Tập (Tập 2)',
    ],
    gradedRelevance: {
      'Sherlock Holmes: Toàn Tập (Tập 1)': 3,
      'Sherlock Holmes: Toàn Tập (Tập 2)': 2,
      'Sherlock Holmes Toàn Tập': 2,
    },
  },
  {
    id: 22,
    query: 'lap trinh python cho nguoi moi bat dau',
    group: 'G3_TYPO',
    split: 'TEST',
    description: 'Tìm sách học lập trình Python tiếng Việt không dấu',
    expectedTitles: [
      'Lập Trình Python Cho Người Mới Bắt Đầu',
      'Python Crash Course',
    ],
    gradedRelevance: {
      'Lập Trình Python Cho Người Mới Bắt Đầu': 3,
      'Python Crash Course': 2,
      'Fluent Python': 1,
    },
  },
  {
    id: 41,
    query: 'thoi quen nguyen tu atomic habits',
    group: 'G3_TYPO',
    split: 'TEST',
    description: 'Tìm sách Atomic Habits gõ không dấu tiếng Việt',
    expectedTitles: ['Atomic Habits (Thay Đổi Tí Hon Hiệu Quả To Lớn)'],
    gradedRelevance: {
      'Atomic Habits (Thay Đổi Tí Hon Hiệu Quả To Lớn)': 3,
      '7 Thói Quen Để Thành Đạt': 1,
    },
  },
  {
    id: 42,
    query: 'bo gia mario puzo',
    group: 'G3_TYPO',
    split: 'TEST',
    description: 'Tìm tiểu thuyết Bố Già không dấu kèm tên tác giả',
    expectedTitles: ['Bố Già (The Godfather)'],
    gradedRelevance: {
      'Bố Già (The Godfather)': 3,
    },
  },
  {
    id: 43,
    query: 'hoang tu be le petit prince',
    group: 'G3_TYPO',
    split: 'TEST',
    description: 'Tìm tác phẩm Hoàng Tử Bé gõ không dấu',
    expectedTitles: ['Hoàng Tử Bé (Le Petit Prince)'],
    gradedRelevance: {
      'Hoàng Tử Bé (Le Petit Prince)': 3,
    },
  },
  {
    id: 44,
    query: 'khoi nghiep tinh gon lean startup',
    group: 'G3_TYPO',
    split: 'TEST',
    description: 'Tìm sách Khởi Nghiệp Tinh Gọn gõ không dấu',
    expectedTitles: ['Khởi Nghiệp Tinh Gọn (The Lean Startup)'],
    gradedRelevance: {
      'Khởi Nghiệp Tinh Gọn (The Lean Startup)': 3,
      'Tạo Lập Mô Hình Kinh Doanh (Business Model Generation)': 1,
    },
  },

  // =========================================================================
  // G4: NEGATIVE / OUT-OF-DOMAIN (4 câu) - Từ khóa rác ngoài phạm vi nhà sách
  // Kỳ vọng: Bộ lọc ngưỡng (Gatekeeper) chặn đứng 100%, trả về rỗng ([])
  // =========================================================================
  {
    id: 11,
    query: 'mua bán xe máy honda wave alpha cũ giá rẻ',
    group: 'G4_NEGATIVE',
    split: 'DEV',
    description: 'Từ khóa ngoài ngành (phương tiện xe cộ)',
    expectedTitles: [],
    mustNotMatch: true,
  },
  {
    id: 12,
    query: 'vé máy bay khứ hồi hà nội đà nẵng sài gòn',
    group: 'G4_NEGATIVE',
    split: 'DEV',
    description: 'Từ khóa ngoài ngành (vé máy bay / du lịch)',
    expectedTitles: [],
    mustNotMatch: true,
  },
  {
    id: 23,
    query: 'máy giặt cửa ngang samsung inverter tiết kiệm điện',
    group: 'G4_NEGATIVE',
    split: 'DEV',
    description: 'Từ khóa ngoài ngành (điện gia dụng / điện máy)',
    expectedTitles: [],
    mustNotMatch: true,
  },
  {
    id: 24,
    query: 'đặt phòng khách sạn resort view biển nha trang phú quốc',
    group: 'G4_NEGATIVE',
    split: 'TEST',
    description: 'Từ khóa ngoài ngành (dịch vụ lưu trú khách sạn)',
    expectedTitles: [],
    mustNotMatch: true,
  },
  {
    id: 45,
    query: 'mua điện thoại iphone 16 pro max trả góp',
    group: 'G4_NEGATIVE',
    split: 'TEST',
    description: 'Từ khóa ngoài ngành (điện thoại di động)',
    expectedTitles: [],
    mustNotMatch: true,
  },
  {
    id: 46,
    query: 'sửa chữa điều hòa máy lạnh tủ lạnh tại nhà',
    group: 'G4_NEGATIVE',
    split: 'TEST',
    description: 'Từ khóa ngoài ngành (dịch vụ sửa điện lạnh)',
    expectedTitles: [],
    mustNotMatch: true,
  },

  // =========================================================================
  // G5: LEXICAL EDGE / VOLUME & ACRONYM (6 câu) - Điểm mù cố hữu của Thuần Vector AI
  // Kỳ vọng: Mô hình nhúng MiniLM hay nhầm Tập 1/Tập 2 hoặc bỏ sót từ viết tắt ngắn (OOV),
  // trong khi 30% trọng số FTS giúp kéo chính xác sách đích danh lên Top 1.
  // =========================================================================
  {
    id: 25,
    query: 'System Design Interview Volume 2',
    group: 'G5_LEXICAL_EDGE',
    split: 'DEV',
    description: 'Phân biệt chính xác Tập/Volume 2 trong cùng bộ sách System Design',
    expectedTitles: [
      "System Design Interview – An Insider's Guide (Volume 2)",
    ],
    gradedRelevance: {
      "System Design Interview – An Insider's Guide (Volume 2)": 3,
      "System Design Interview – An Insider's Guide (Volume 1)": 1,
    },
  },
  {
    id: 26,
    query: 'Sherlock Holmes Tập 2',
    group: 'G5_LEXICAL_EDGE',
    split: 'DEV',
    description: 'Phân biệt chính xác Tập 2 trong bộ truyện Sherlock Holmes',
    expectedTitles: ['Sherlock Holmes: Toàn Tập (Tập 2)'],
    gradedRelevance: {
      'Sherlock Holmes: Toàn Tập (Tập 2)': 3,
      'Sherlock Holmes: Toàn Tập (Tập 1)': 1,
    },
  },
  {
    id: 27,
    query: 'Những Người Khốn Khổ Tập 2',
    group: 'G5_LEXICAL_EDGE',
    split: 'DEV',
    description: 'Phân biệt chính xác Tập 2 trong bộ tiểu thuyết Những Người Khốn Khổ',
    expectedTitles: ['Những Người Khốn Khổ (Tập 2)'],
    gradedRelevance: {
      'Những Người Khốn Khổ (Tập 2)': 3,
      'Những Người Khốn Khổ (Tập 1)': 1,
    },
  },
  {
    id: 28,
    query: 'DDIA',
    group: 'G5_LEXICAL_EDGE',
    split: 'DEV',
    description: 'Từ viết tắt chuyên ngành OOV (Designing Data-Intensive Applications)',
    expectedTitles: ['Designing Data-Intensive Applications (DDIA)'],
    gradedRelevance: {
      'Designing Data-Intensive Applications (DDIA)': 3,
    },
  },
  {
    id: 29,
    query: 'DDD',
    group: 'G5_LEXICAL_EDGE',
    split: 'DEV',
    description: 'Từ viết tắt chuyên ngành OOV (Domain-Driven Design)',
    expectedTitles: ['Domain-Driven Design (DDD): Tác Động Vào Lõi Phần Mềm'],
    gradedRelevance: {
      'Domain-Driven Design (DDD): Tác Động Vào Lõi Phần Mềm': 3,
    },
  },
  {
    id: 30,
    query: 'Code Complete Tập 2',
    group: 'G5_LEXICAL_EDGE',
    split: 'TEST',
    description: 'Tìm đích danh sách kèm số tập cụ thể Code Complete (Tập 2)',
    expectedTitles: ['Code Complete (Tập 2)'],
    gradedRelevance: {
      'Code Complete (Tập 2)': 3,
      'Clean Code - Mã Sạch': 1,
    },
  },
  {
    id: 47,
    query: 'CLRS',
    group: 'G5_LEXICAL_EDGE',
    split: 'TEST',
    description: 'Từ viết tắt chuyên ngành OOV (Introduction to Algorithms - CLRS)',
    expectedTitles: ['Introduction to Algorithms (CLRS)'],
    gradedRelevance: {
      'Introduction to Algorithms (CLRS)': 3,
      'Grokking Algorithms - Thuật Toán Trực Quan': 1,
    },
  },
  {
    id: 48,
    query: 'SRE',
    group: 'G5_LEXICAL_EDGE',
    split: 'TEST',
    description: 'Từ viết tắt chuyên ngành OOV (Site Reliability Engineering)',
    expectedTitles: ['Site Reliability Engineering (SRE)'],
    gradedRelevance: {
      'Site Reliability Engineering (SRE)': 3,
      'The DevOps Handbook': 1,
    },
  },
  {
    id: 49,
    query: 'GTD',
    group: 'G5_LEXICAL_EDGE',
    split: 'TEST',
    description: 'Từ viết tắt chuyên ngành OOV (Getting Things Done - GTD)',
    expectedTitles: ['Bí Mật Của Phút 60 (Getting Things Done - GTD)'],
    gradedRelevance: {
      'Bí Mật Của Phút 60 (Getting Things Done - GTD)': 3,
      'Deep Work - Làm Việc Sâu': 1,
    },
  },
  {
    id: 50,
    query: 'Marketing 5.0',
    group: 'G5_LEXICAL_EDGE',
    split: 'TEST',
    description: 'Phân biệt chính xác phiên bản số Marketing 5.0 so với Marketing 4.0',
    expectedTitles: ['Marketing 5.0: Công Nghệ Vị Nhân Sinh'],
    gradedRelevance: {
      'Marketing 5.0: Công Nghệ Vị Nhân Sinh': 3,
      'Tiếp Thị 4.0 (Marketing 4.0)': 1,
    },
  },
];

export function getBenchmarkQueriesBySplit(
  split: 'DEV' | 'TEST' | 'ALL' = 'ALL',
): BenchmarkQueryItem[] {
  if (split === 'ALL') return BENCHMARK_QUERIES;
  return BENCHMARK_QUERIES.filter((q) => q.split === split);
}
