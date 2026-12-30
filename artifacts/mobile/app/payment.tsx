import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  TextInput,
  ActivityIndicator,
  Platform,
  Alert,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useApp } from '@/context/AppContext';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useColors } from '@/hooks/useColors';
import {
  Board,
  Chapter,
  Standard,
  eduApi,
  getPublicCurriculumBootstrap,
  subscriptionApi,
  type Subject,
} from '@/services/api';

export interface PlanItem {
  id: number | string;
  name: string;
  price: number;
  questionLimit?: number | null;
  accessScope?: 'all' | 'board' | 'standard' | 'subject' | 'chapter' | string;
  durationDays?: number | null;
  boardId?: number | string | null;
  standardId?: number | string | null;
  subjectId?: number | string | null;
  chapterId?: number | string | null;
  boardName?: string | null;
  standardName?: string | null;
  subjectName?: string | null;
  chapterName?: string | null;
  description?: string;
  isActive?: boolean;
  discountPercent?: number;
  promoCode?: string;
}

const SCOPE_LABELS: Record<string, { label: string; bg: string; color: string; icon: keyof typeof Ionicons.glyphMap }> = {
  all: { label: 'All Access', bg: '#ECFDF5', color: '#065F46', icon: 'infinite-outline' },
  board: { label: 'Specific Board', bg: '#EFF6FF', color: '#1E40AF', icon: 'school-outline' },
  standard: { label: 'Specific Standard', bg: '#EEF2FF', color: '#3730A3', icon: 'layers-outline' },
  subject: { label: 'Specific Subject', bg: '#FFF7ED', color: '#9A3412', icon: 'book-outline' },
  chapter: { label: 'Specific Chapter', bg: '#FAF5FF', color: '#6B21A8', icon: 'document-text-outline' },
};

export default function PaymentScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && width >= 860;

  const params = useLocalSearchParams<{ subjectId?: string }>();
  const {
    studentName,
    studentEmail,
    boardId,
    standardId,
    boardName,
    standardName,
    isPremium,
    subscriptionStatus,
    isSubjectUnlocked,
    refreshSubscription,
  } = useApp();

  const formatDateTime = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const { razorpayKey } = useAppSettings();

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [selectedSubjectId, setSelectedSubjectId] = useState<string | number | null>(
    params.subjectId || null
  );
  const [allBoards, setAllBoards] = useState<Board[]>([]);
  const [allStandards, setAllStandards] = useState<Standard[]>([]);
  const [selectedScopeBoardId, setSelectedScopeBoardId] = useState<string | number | null>(boardId || null);
  const [selectedScopeStandardId, setSelectedScopeStandardId] = useState<string | number | null>(standardId || null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [selectedChapterId, setSelectedChapterId] = useState<string | number | null>(null);
  const [loadingChapters, setLoadingChapters] = useState(false);

  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | number | null>(null);

  const [loadingSubjects, setLoadingSubjects] = useState(true);
  const [loadingPlans, setLoadingPlans] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [pendingOrderId, setPendingOrderId] = useState<string | null>(null);
  const [checkingPending, setCheckingPending] = useState(false);
  const pollRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState<string | null>(null);
  const [discountPercent, setDiscountPercent] = useState<number>(0);
  const [promoMessage, setPromoMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [paymentSuccess, setPaymentSuccess] = useState<{
    subjectName: string;
    planName: string;
    amount: number;
  } | null>(null);

  // 1. Fetch ALL active plans upfront (regardless of subject)
  useEffect(() => {
    setLoadingPlans(true);
    subscriptionApi
      .getPlans()
      .then((raw: any) => {
        const arr: PlanItem[] = Array.isArray(raw) ? raw : raw?.data ?? [];
        setPlans(arr);
        if (arr.length > 0 && !selectedPlanId) {
          setSelectedPlanId(arr[0].id);
        }
        setLoadingPlans(false);
      })
      .catch(() => setLoadingPlans(false));
  }, []);

  // 2. Fetch boards/standards and student's subjects for scope pickers when needed
  useEffect(() => {
    getPublicCurriculumBootstrap()
      .then((res) => {
        const bList = res.boards || [];
        const sList = res.standards || [];
        setAllBoards(bList);
        setAllStandards(sList);
        if (!selectedScopeBoardId && bList.length > 0) {
          setSelectedScopeBoardId(boardId || bList[0]?.id || null);
        }
      })
      .catch(() => {});
  }, []);

  const scopeStandardsForBoard = React.useMemo(() => {
    if (!selectedScopeBoardId) return allStandards;
    const filtered = allStandards.filter(
      (s) => String((s as any).boardId ?? '') === String(selectedScopeBoardId)
    );
    return filtered.length > 0 ? filtered : allStandards;
  }, [allStandards, selectedScopeBoardId]);

  useEffect(() => {
    if (scopeStandardsForBoard.length === 0) return;
    const stillValid = scopeStandardsForBoard.some(
      (s) => String(s.id ?? (s as any)._id) === String(selectedScopeStandardId)
    );
    if (!stillValid) {
      setSelectedScopeStandardId(scopeStandardsForBoard[0].id ?? (scopeStandardsForBoard[0] as any)._id);
      setSelectedSubjectId(null);
      setSelectedChapterId(null);
    }
  }, [scopeStandardsForBoard]);

  const selectedPlan = plans.find((p) => String(p.id) === String(selectedPlanId));
  const selectedScope = String(selectedPlan?.accessScope || 'all').toLowerCase();

  useEffect(() => {
    const effBoard = selectedPlan?.boardId || selectedScopeBoardId || boardId;
    const effStd = selectedPlan?.standardId || selectedScopeStandardId || standardId;
    if (!effBoard || !effStd) {
      setSubjects([]);
      setLoadingSubjects(false);
      return;
    }
    setLoadingSubjects(true);
    eduApi
      .getSubjects(String(effBoard), String(effStd))
      .then((data) => {
        setSubjects(data);
        if (data.length > 0 && !data.some((d) => String(d.id || (d as any)._id) === String(selectedSubjectId))) {
          setSelectedSubjectId(data[0].id || (data[0] as any)._id);
        } else if (data.length === 0) {
          setSelectedSubjectId(null);
        }
        setLoadingSubjects(false);
      })
      .catch((err) => {
        console.error('Failed to load subjects', err);
        setLoadingSubjects(false);
      });
  }, [boardId, standardId, selectedScopeBoardId, selectedScopeStandardId, selectedPlan?.boardId, selectedPlan?.standardId]);

  // Fetch chapters when needed for a chapter-scoped plan without fixed chapterId
  useEffect(() => {
    const effSub = selectedPlan?.subjectId || selectedSubjectId;
    if (selectedScope !== 'chapter' || selectedPlan?.chapterId || !effSub) {
      return;
    }
    setLoadingChapters(true);
    eduApi
      .getChapters(
        String(selectedPlan?.boardId || selectedScopeBoardId || boardId || ''),
        String(selectedPlan?.standardId || selectedScopeStandardId || standardId || ''),
        String(effSub)
      )
      .then((chs) => {
        setChapters(chs || []);
        if (chs?.length > 0 && !chs.some((c) => String(c.id || (c as any)._id) === String(selectedChapterId))) {
          setSelectedChapterId(chs[0].id || (chs[0] as any)._id);
        }
        setLoadingChapters(false);
      })
      .catch(() => setLoadingChapters(false));
  }, [selectedScope, selectedPlan?.subjectId, selectedPlan?.chapterId, selectedSubjectId]);

  const selectedSubject = subjects.find(
    (s) => String(s.id || (s as any)._id) === String(selectedPlan?.subjectId || selectedSubjectId)
  );
  const selectedChapter = chapters.find(
    (c) => String(c.id || (c as any)._id) === String(selectedPlan?.chapterId || selectedChapterId)
  );
  const isUnlocked = selectedSubjectId ? isSubjectUnlocked(selectedSubjectId) : false;

  const basePrice = selectedPlan?.price || 0;
  const discountAmount = discountPercent > 0 ? Math.round((basePrice * discountPercent) / 100) : 0;
  const finalPrice = Math.max(0, basePrice - discountAmount);

  const handleApplyPromo = () => {
    setPromoMessage(null);
    const code = promoCode.trim().toUpperCase();
    if (!code) return;

    if (selectedPlan?.promoCode && selectedPlan.promoCode.toUpperCase() === code) {
      setAppliedPromo(code);
      setDiscountPercent(selectedPlan.discountPercent || 15);
      setPromoMessage({ type: 'success', text: `Coupon ${code} applied! ${selectedPlan.discountPercent || 15}% OFF` });
    } else if (code === 'STUDENT10' || code === 'KPARK10') {
      setAppliedPromo(code);
      setDiscountPercent(10);
      setPromoMessage({ type: 'success', text: `Coupon ${code} applied! 10% discount added.` });
    } else if (code === 'EXAMPRO' || code === 'SUPER20') {
      setAppliedPromo(code);
      setDiscountPercent(20);
      setPromoMessage({ type: 'success', text: `Coupon ${code} applied! 20% discount added.` });
    } else {
      setPromoMessage({ type: 'error', text: 'Invalid coupon code.' });
    }
  };

  const resolveOrderScopeTargets = () => {
    const bId = selectedPlan?.boardId ?? (selectedScope !== 'all' ? (selectedScopeBoardId || boardId) : null);
    const stdId =
      selectedPlan?.standardId ??
      (selectedScope === 'standard' || selectedScope === 'subject' || selectedScope === 'chapter'
        ? (selectedScopeStandardId || standardId)
        : null);
    const subId =
      selectedPlan?.subjectId ??
      (selectedScope === 'subject' || selectedScope === 'chapter' ? selectedSubjectId : null);
    const chId =
      selectedPlan?.chapterId ?? (selectedScope === 'chapter' ? selectedChapterId : null);
    return { bId, stdId, subId, chId };
  };

  const getScopeSummaryLabel = () => {
    if (!selectedPlan) return 'Selected Plan';
    if (selectedScope === 'all') return 'All Boards, Classes, Subjects & Chapters';
    if (selectedScope === 'board') {
      return selectedPlan.boardName || allBoards.find((b) => String(b.id) === String(selectedScopeBoardId || boardId))?.name || 'Selected Board';
    }
    if (selectedScope === 'standard') {
      return selectedPlan.standardName || allStandards.find((s) => String(s.id) === String(selectedScopeStandardId || standardId))?.name || 'Selected Class';
    }
    if (selectedScope === 'chapter') {
      return selectedPlan.chapterName || selectedChapter?.name || 'Selected Chapter';
    }
    return selectedPlan.subjectName || selectedSubject?.name || 'Selected Subject';
  };

  const handleCheckout = async () => {
    if (!selectedPlan) {
      Alert.alert('Selection Required', 'Please select a plan to proceed.');
      return;
    }
    if (!studentEmail) {
      router.push('/login');
      return;
    }

    const { bId, stdId, subId, chId } = resolveOrderScopeTargets();
    if (selectedScope === 'board' && !bId) {
      Alert.alert('Board Required', 'Please choose which board you want to unlock.');
      return;
    }
    if (selectedScope === 'standard' && !stdId) {
      Alert.alert('Class Required', 'Please choose which class/standard you want to unlock.');
      return;
    }
    if (selectedScope === 'subject' && !subId) {
      Alert.alert('Subject Required', 'Please select which subject you want to unlock.');
      return;
    }
    if (selectedScope === 'chapter' && (!subId || !chId)) {
      Alert.alert('Chapter Required', 'Please select the subject and chapter you want to unlock.');
      return;
    }

    setIsProcessing(true);

    try {
      // 1. Create order on backend (requires authenticated student session)
      const orderRes = await subscriptionApi.createOrder({
        planId: selectedPlan.id,
        boardId: bId || undefined,
        standardId: stdId || undefined,
        subjectId: subId || undefined,
        chapterId: chId || undefined,
        promoCode: appliedPromo || undefined,
      });

      if (!orderRes?.orderId) {
        throw new Error('Could not create payment order on server.');
      }

      if (orderRes.isFreeActivation || orderRes.paid || finalPrice <= 0) {
        await refreshSubscription();
        setPendingOrderId(null);
        setIsProcessing(false);
        setPaymentSuccess({
          subjectName: getScopeSummaryLabel(),
          planName: selectedPlan.name,
          amount: 0,
        });
        return;
      }

      const orderId = orderRes.orderId;
      setPendingOrderId(orderId);
      const activeRazorpayKey = orderRes.keyId || razorpayKey;
      if (!activeRazorpayKey) {
        throw new Error('Payment gateway key is not configured on the server.');
      }

      const stopPolling = () => {
        if (pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      };

      const checkServerOrder = async (silent = true) => {
        try {
          if (!silent) setCheckingPending(true);
          const check = await subscriptionApi.checkOrder(orderId);
          if (check?.paid) {
            stopPolling();
            await refreshSubscription();
            setPendingOrderId(null);
            setIsProcessing(false);
            setPaymentSuccess({
              subjectName: getScopeSummaryLabel(),
              planName: selectedPlan.name,
              amount: finalPrice,
            });
            return true;
          }
          if (check?.failed) {
            stopPolling();
            setPendingOrderId(null);
            setIsProcessing(false);
            Alert.alert('Razorpay Payment Declined', check.failureReason || 'Payment failed on Razorpay.');
            return false;
          }
          if (!silent) {
            Alert.alert('Payment Still Pending', 'Razorpay has not confirmed capture yet. If money was debited, wait 10–15 seconds and tap Verify again.');
          }
        } catch {
          if (!silent) {
            Alert.alert('Check Failed', 'Could not reach payment server right now.');
          }
        } finally {
          if (!silent) setCheckingPending(false);
        }
        return false;
      };

      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const loadScript = (src: string) =>
          new Promise<boolean>((resolve) => {
            if ((window as any).Razorpay) return resolve(true);
            const script = document.createElement('script');
            script.src = src;
            script.onload = () => resolve(true);
            script.onerror = () => resolve(false);
            document.body.appendChild(script);
          });

        const loaded = await loadScript('https://checkout.razorpay.com/v1/checkout.js');
        if (!loaded) {
          Alert.alert('Payment Error', 'Failed to load Razorpay checkout script. Please check your internet connection.');
          setIsProcessing(false);
          return;
        }

        const options = {
          key: activeRazorpayKey,
          amount: orderRes.amountInPaise ?? Math.round(finalPrice * 100),
          currency: 'INR',
          name: 'Knowledge Park',
          description: `${selectedPlan.name} (${getScopeSummaryLabel()})`,
          image: '/favicon.svg',
          order_id: orderId,
          prefill: {
            name: studentName || 'Student',
            email: studentEmail || '',
          },
          theme: {
            color: '#C85C3E',
          },
          handler: async (response: any) => {
            stopPolling();
            try {
              const verifyRes = await subscriptionApi.verifyPayment('', {
                razorpay_order_id: response?.razorpay_order_id || orderId,
                razorpay_payment_id: response?.razorpay_payment_id,
                razorpay_signature: response?.razorpay_signature,
              });
              if (!verifyRes?.success) {
                throw new Error(verifyRes?.message || 'Payment verification failed.');
              }
              await refreshSubscription();
              setPendingOrderId(null);
              setPaymentSuccess({
                subjectName: getScopeSummaryLabel(),
                planName: selectedPlan.name,
                amount: finalPrice,
              });
            } catch (err: any) {
              // Fallback: reconcile directly via Razorpay orders API in case signature callback differed
              const ok = await checkServerOrder(true);
              if (!ok) {
                Alert.alert('Verification Pending', err?.message || 'Tap "Check & Verify Payment" below once UPI confirmation completes.');
              }
            } finally {
              setIsProcessing(false);
            }
          },
          modal: {
            ondismiss: async () => {
              stopPolling();
              await checkServerOrder(true);
              setIsProcessing(false);
            },
          },
        };

        const rzp = new (window as any).Razorpay(options);
        rzp.on('payment.failed', (resp: any) => {
          stopPolling();
          Alert.alert('Payment Failed', resp?.error?.description || 'Payment was not completed.');
          setIsProcessing(false);
        });
        rzp.open();

        // Poll Razorpay order capture status every 4s in case UPI QR modal hangs after payment
        stopPolling();
        pollRef.current = setInterval(() => {
          checkServerOrder(true).then((ok) => {
            if (ok) {
              try { rzp.close?.(); } catch {}
            }
          });
        }, 4000);
      } else {
        // Native fallback: navigate to WebView checkout or simulate
        router.push({
          pathname: '/checkout',
          params: {
            orderId,
            amount: String(Math.round(finalPrice * 100)),
            currency: 'INR',
            token: '',
            email: studentEmail,
            name: studentName || 'Student',
            activePlanId: String(selectedPlan.id),
            activePlanName: selectedPlan.name,
          },
        });
        setIsProcessing(false);
      }
    } catch (err: any) {
      Alert.alert('Error', err?.message || 'Failed to initialize payment');
      setIsProcessing(false);
    }
  };

  return (
    <View style={[styles.root, { backgroundColor: '#FDFBF7' }]}>
      {/* Header */}
      <LinearGradient
        colors={['#C85C3E', '#9E3F2B']}
        style={[styles.header, { paddingTop: insets.top + (Platform.OS === 'web' ? 16 : 8) }]}
      >
        <View style={styles.headerRow}>
          <Pressable
            onPress={() => {
              if (router.canGoBack() && isPremium) router.back();
              else if (isPremium) router.replace('/subjects');
              else router.replace('/settings');
            }}
            style={styles.backBtn}
          >
            <Ionicons name={isPremium ? "arrow-back" : "settings-outline"} size={20} color="#FFF" />
          </Pressable>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={styles.headerTitle}>Subject Access & Plans</Text>
            <Text style={styles.headerSubtitle}>
              {boardName || 'Curriculum'} • {standardName || 'Standard'}
            </Text>
          </View>
        </View>
      </LinearGradient>

      <ScrollView
        contentContainerStyle={[
          styles.scrollBody,
          isDesktop && styles.desktopScrollBody,
          { paddingBottom: insets.bottom + 40 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Server-Verified Plan & Quota Banner */}
        {!paymentSuccess && (
          <View
            style={{
              backgroundColor: isPremium ? '#ECFDF5' : '#FFF7ED',
              borderColor: isPremium ? '#A7F3D0' : '#FED7AA',
              borderWidth: 1,
              borderRadius: 16,
              padding: 16,
              marginBottom: 16,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                <Ionicons
                  name={isPremium ? 'shield-checkmark' : 'lock-closed'}
                  size={20}
                  color={isPremium ? '#059669' : '#C85C3E'}
                />
                <Text style={{ fontSize: 15, fontWeight: '800', color: isPremium ? '#065F46' : '#9E3F2B' }}>
                  {isPremium
                    ? `Active Plan: ${subscriptionStatus?.subscription?.planName || 'Active'}`
                    : subscriptionStatus?.isQuotaExhausted
                      ? 'Question Quota Exhausted — Upgrade or Renew Plan'
                      : subscriptionStatus?.isExpired
                        ? 'Plan Expired — Renew to Continue Learning'
                        : 'Subscription Required to Access Questions & Tests'}
                </Text>
              </View>
              {isPremium && (
                <Pressable
                  onPress={() => router.replace('/subjects')}
                  style={{
                    backgroundColor: '#059669',
                    paddingHorizontal: 14,
                    paddingVertical: 8,
                    borderRadius: 10,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 12 }}>Continue to Subjects</Text>
                  <Ionicons name="arrow-forward" size={14} color="#FFF" />
                </Pressable>
              )}
            </View>

            {subscriptionStatus?.subscription ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 10 }}>
                <Text style={{ fontSize: 12, color: '#3D2D27', fontWeight: '600' }}>
                  Questions Used: {subscriptionStatus.subscription.questionsUsed}
                  {subscriptionStatus.subscription.questionLimit
                    ? ` / ${subscriptionStatus.subscription.questionLimit} (${subscriptionStatus.subscription.questionsRemaining ?? 0} left)`
                    : ' (Unlimited)'}
                </Text>
                <Text style={{ fontSize: 12, color: '#5A4A42' }}>
                  Purchased: {formatDateTime(subscriptionStatus.subscription.purchasedAt || subscriptionStatus.subscription.activatedAt)}
                </Text>
                <Text style={{ fontSize: 12, color: '#5A4A42' }}>
                  Expires: {subscriptionStatus.subscription.expireAt ? formatDateTime(subscriptionStatus.subscription.expireAt) : 'No Expiry'}
                </Text>
                {subscriptionStatus.subscription.lastUsedAt ? (
                  <Text style={{ fontSize: 12, color: '#5A4A42' }}>
                    Last Used: {formatDateTime(subscriptionStatus.subscription.lastUsedAt)}
                  </Text>
                ) : null}
              </View>
            ) : (
              <Text style={{ fontSize: 12, color: '#7C2D12', marginTop: 6 }}>
                Select your subject & plan below and complete Razorpay payment to unlock verified access in the database.
              </Text>
            )}
          </View>
        )}

        {/* Payment Success View */}
        {paymentSuccess ? (
          <View style={styles.successCard}>
            <View style={styles.successIconWrap}>
              <Ionicons name="checkmark-circle" size={64} color="#10B981" />
            </View>
            <Text style={styles.successTitle}>Subject Unlocked!</Text>
            <Text style={styles.successDesc}>
              Congratulations! Full access to <Text style={{ fontWeight: '800' }}>{paymentSuccess.subjectName}</Text> has been successfully activated.
            </Text>
            <View style={styles.successReceipt}>
              <View style={styles.receiptRow}>
                <Text style={styles.receiptLabel}>Plan</Text>
                <Text style={styles.receiptValue}>{paymentSuccess.planName}</Text>
              </View>
              <View style={styles.receiptRow}>
                <Text style={styles.receiptLabel}>Amount Paid</Text>
                <Text style={[styles.receiptValue, { color: '#C85C3E', fontWeight: '800' }]}>
                  ₹{paymentSuccess.amount}
                </Text>
              </View>
            </View>
            <Pressable
              style={styles.actionBtn}
              onPress={() => router.replace('/subjects')}
            >
              <Text style={styles.actionBtnText}>Go to Subjects & Start Learning</Text>
              <Ionicons name="arrow-forward" size={18} color="#FFF" />
            </Pressable>
            <Pressable
              onPress={() => router.replace('/onboarding')}
              style={{
                marginTop: 10,
                width: '100%',
                paddingVertical: 12,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: '#E6DCD2',
                backgroundColor: '#FAF7F2',
                alignItems: 'center',
                justifyContent: 'center',
                flexDirection: 'row',
                gap: 6,
              }}
            >
              <Ionicons name="school-outline" size={16} color="#9E3F2B" />
              <Text style={{ color: '#9E3F2B', fontWeight: '700', fontSize: 13 }}>
                Select / Change Board & Class
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={[styles.container, isDesktop && styles.desktopRow]}>
            {/* Left / Step 1: Plan Selector (Shows All Plans & Their Access Scope First) */}
            <View style={[styles.colRight, isDesktop && styles.desktopColLeft]}>
              <Text style={styles.sectionHeading}>1. Choose Your Plan</Text>
              <Text style={styles.sectionSub}>Select the plan & access level that fits your study goals</Text>

              {loadingPlans ? (
                <ActivityIndicator size="small" color="#C85C3E" style={{ marginVertical: 30 }} />
              ) : plans.length === 0 ? (
                <View style={styles.couponCard}>
                  <Text style={{ fontSize: 13, color: '#76645B' }}>No active plans available right now.</Text>
                </View>
              ) : (
                <View style={styles.plansContainer}>
                  {plans.map((p) => {
                    const isPlanSel = String(p.id) === String(selectedPlanId);
                    const pScope = String(p.accessScope || 'all').toLowerCase();
                    const scopeMeta = SCOPE_LABELS[pScope] || SCOPE_LABELS.all;
                    const scopeTargetText =
                      pScope === 'board' && p.boardName
                        ? `Board: ${p.boardName}`
                        : pScope === 'standard' && p.standardName
                          ? `Class: ${p.standardName}`
                          : pScope === 'subject' && p.subjectName
                            ? `Subject: ${p.subjectName}`
                            : pScope === 'chapter' && p.chapterName
                              ? `Chapter: ${p.chapterName}`
                              : null;

                    return (
                      <Pressable
                        key={String(p.id)}
                        onPress={() => setSelectedPlanId(p.id)}
                        style={[styles.planCard, isPlanSel && styles.planCardSelected]}
                      >
                        <View style={styles.planHeader}>
                          <View style={{ flex: 1, gap: 4 }}>
                            <View style={{
                              alignSelf: 'flex-start',
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 4,
                              paddingHorizontal: 8,
                              paddingVertical: 3,
                              borderRadius: 999,
                              backgroundColor: scopeMeta.bg,
                              marginBottom: 2,
                            }}>
                              <Ionicons name={scopeMeta.icon} size={12} color={scopeMeta.color} />
                              <Text style={{ fontSize: 10, fontWeight: '800', color: scopeMeta.color }}>
                                {scopeMeta.label}
                              </Text>
                            </View>
                            <Text style={styles.planName}>{p.name}</Text>
                            {scopeTargetText && (
                              <Text style={{ fontSize: 11, fontWeight: '700', color: '#9E3F2B' }}>
                                Includes {scopeTargetText}
                              </Text>
                            )}
                            {p.description && (
                              <Text style={styles.planDesc}>{p.description}</Text>
                            )}
                          </View>
                          <View style={styles.planPriceWrap}>
                            {p.price <= 0 ? (
                              <Text style={[styles.planPrice, { color: '#059669' }]}>FREE</Text>
                            ) : (
                              <>
                                <Text style={styles.planCurrency}>₹</Text>
                                <Text style={styles.planPrice}>{p.price}</Text>
                              </>
                            )}
                          </View>
                        </View>

                        <View style={styles.planFeatures}>
                          <View style={styles.featureItem}>
                            <Ionicons name="checkmark-circle-outline" size={15} color="#10B981" />
                            <Text style={styles.featureText}>
                              {p.questionLimit ? `${p.questionLimit} Practice Questions` : 'Unlimited Practice Questions'}
                            </Text>
                          </View>
                          <View style={styles.featureItem}>
                            <Ionicons name="checkmark-circle-outline" size={15} color="#10B981" />
                            <Text style={styles.featureText}>
                              {p.durationDays ? `${p.durationDays} Days Validity` : 'Lifetime / No Expiry'}
                            </Text>
                          </View>
                        </View>

                        <View style={styles.selectRadioRow}>
                          <View style={[styles.radioCircle, isPlanSel && styles.radioCircleSelected]}>
                            {isPlanSel && <View style={styles.radioInner} />}
                          </View>
                          <Text style={[styles.selectRadioText, isPlanSel && { fontWeight: '700', color: '#9E3F2B' }]}>
                            {isPlanSel ? 'Selected Plan' : 'Select Plan'}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>

            {/* Right / Step 2: Conditional Scope Target (ONLY when plan requires user choice) + Coupon & Pay */}
            <View style={[styles.colLeft, isDesktop && styles.desktopColRight]}>
              <Text style={styles.sectionHeading}>
                {selectedScope === 'all'
                  ? '2. Access Scope & Checkout'
                  : selectedScope === 'board'
                    ? '2. Board Access & Checkout'
                    : selectedScope === 'standard'
                      ? '2. Class / Standard Access & Checkout'
                      : selectedScope === 'chapter'
                        ? '2. Chapter Access & Checkout'
                        : '2. Subject Access & Checkout'}
              </Text>
              <Text style={styles.sectionSub}>{getScopeSummaryLabel()}</Text>

              {/* Scope Details Card — Only prompts Subject/Chapter/Board/Standard when plan needs student selection */}
              {selectedScope === 'all' ? (
                <View style={styles.alreadyUnlockedBanner}>
                  <Ionicons name="infinite" size={22} color="#059669" />
                  <Text style={styles.alreadyUnlockedText}>
                    <Text style={{ fontWeight: '800' }}>All Access Plan:</Text> No subject selection needed — unlocks all boards, standards, subjects, chapters, and AI tutor features within your quota.
                  </Text>
                </View>
              ) : selectedScope === 'board' ? (
                selectedPlan?.boardId ? (
                  <View style={styles.alreadyUnlockedBanner}>
                    <Ionicons name="school" size={20} color="#1E40AF" />
                    <Text style={styles.alreadyUnlockedText}>
                      This plan unlocks all standards & subjects in <Text style={{ fontWeight: '800' }}>{selectedPlan.boardName || 'the configured board'}</Text>.
                    </Text>
                  </View>
                ) : (
                  <View style={[styles.couponCard, { gap: 8 }]}>
                    <Text style={styles.couponLabel}>Select Board to Unlock</Text>
                    <View style={styles.subjectList}>
                      {allBoards.map((b) => {
                        const bId = String(b.id ?? (b as any)._id ?? '');
                        const isSel = bId === String(selectedScopeBoardId);
                        return (
                          <Pressable
                            key={bId}
                            onPress={() => setSelectedScopeBoardId(bId)}
                            style={[styles.subjectCard, isSel && styles.subjectCardSelected]}
                          >
                            <Text style={[styles.subjectName, isSel && { color: '#9E3F2B', fontWeight: '800' }]}>{b.name}</Text>
                            {isSel && <Ionicons name="checkmark-circle" size={18} color="#C85C3E" />}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )
              ) : selectedScope === 'standard' ? (
                selectedPlan?.standardId ? (
                  <View style={styles.alreadyUnlockedBanner}>
                    <Ionicons name="layers" size={20} color="#3730A3" />
                    <Text style={styles.alreadyUnlockedText}>
                      This plan unlocks all subjects in <Text style={{ fontWeight: '800' }}>{selectedPlan.standardName || 'the configured class'}</Text>.
                    </Text>
                  </View>
                ) : (
                  <View style={[styles.couponCard, { gap: 10 }]}>
                    <Text style={styles.couponLabel}>1. Select Board</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {allBoards.map((b) => {
                        const bId = String(b.id ?? (b as any)._id ?? '');
                        const isSel = bId === String(selectedScopeBoardId);
                        return (
                          <Pressable
                            key={bId}
                            onPress={() => {
                              setSelectedScopeBoardId(bId);
                              setSelectedScopeStandardId(null);
                            }}
                            style={{
                              paddingHorizontal: 12,
                              paddingVertical: 8,
                              borderRadius: 10,
                              borderWidth: 1.5,
                              borderColor: isSel ? '#C85C3E' : '#E6DCD2',
                              backgroundColor: isSel ? '#FFF5EE' : '#FAF7F2',
                            }}
                          >
                            <Text style={{ fontSize: 12, fontWeight: isSel ? '800' : '600', color: isSel ? '#9E3F2B' : '#3D2D27' }}>
                              {b.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <Text style={[styles.couponLabel, { marginTop: 4 }]}>2. Select Class / Standard to Unlock</Text>
                    <View style={styles.subjectList}>
                      {scopeStandardsForBoard.map((s) => {
                        const sId = String(s.id ?? (s as any)._id ?? '');
                        const isSel = sId === String(selectedScopeStandardId);
                        return (
                          <Pressable
                            key={sId}
                            onPress={() => setSelectedScopeStandardId(sId)}
                            style={[styles.subjectCard, isSel && styles.subjectCardSelected]}
                          >
                            <Text style={[styles.subjectName, isSel && { color: '#9E3F2B', fontWeight: '800' }]}>{s.name}</Text>
                            {isSel && <Ionicons name="checkmark-circle" size={18} color="#C85C3E" />}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )
              ) : selectedScope === 'subject' && selectedPlan?.subjectId ? (
                <View style={styles.alreadyUnlockedBanner}>
                  <Ionicons name="book" size={20} color="#9A3412" />
                  <Text style={styles.alreadyUnlockedText}>
                    This plan specifically unlocks <Text style={{ fontWeight: '800' }}>{selectedPlan.subjectName || 'the selected subject'}</Text>.
                  </Text>
                </View>
              ) : selectedScope === 'chapter' && selectedPlan?.chapterId ? (
                <View style={styles.alreadyUnlockedBanner}>
                  <Ionicons name="document-text" size={20} color="#6B21A8" />
                  <Text style={styles.alreadyUnlockedText}>
                    This plan specifically unlocks <Text style={{ fontWeight: '800' }}>{selectedPlan.chapterName || 'the selected chapter'}</Text>.
                  </Text>
                </View>
              ) : (
                <View style={{ marginBottom: 16 }}>
                  {!selectedPlan?.boardId && allBoards.length > 0 && (
                    <View style={[styles.couponCard, { gap: 8, marginBottom: 12 }]}>
                      <Text style={styles.couponLabel}>1. Select Board</Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {allBoards.map((b) => {
                          const bId = String(b.id ?? (b as any)._id ?? '');
                          const isSel = bId === String(selectedScopeBoardId);
                          return (
                            <Pressable
                              key={bId}
                              onPress={() => {
                                setSelectedScopeBoardId(bId);
                                setSelectedScopeStandardId(null);
                                setSelectedSubjectId(null);
                                setSelectedChapterId(null);
                              }}
                              style={{
                                paddingHorizontal: 12,
                                paddingVertical: 8,
                                borderRadius: 10,
                                borderWidth: 1.5,
                                borderColor: isSel ? '#C85C3E' : '#E6DCD2',
                                backgroundColor: isSel ? '#FFF5EE' : '#FAF7F2',
                              }}
                            >
                              <Text style={{ fontSize: 12, fontWeight: isSel ? '800' : '600', color: isSel ? '#9E3F2B' : '#3D2D27' }}>
                                {b.name}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>

                      {!selectedPlan?.standardId && scopeStandardsForBoard.length > 0 && (
                        <>
                          <Text style={[styles.couponLabel, { marginTop: 6 }]}>2. Select Class / Grade</Text>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {scopeStandardsForBoard.map((st) => {
                              const stId = String(st.id ?? (st as any)._id ?? '');
                              const isSelSt = stId === String(selectedScopeStandardId);
                              return (
                                <Pressable
                                  key={stId}
                                  onPress={() => {
                                    setSelectedScopeStandardId(stId);
                                    setSelectedSubjectId(null);
                                    setSelectedChapterId(null);
                                  }}
                                  style={{
                                    paddingHorizontal: 12,
                                    paddingVertical: 8,
                                    borderRadius: 10,
                                    borderWidth: 1.5,
                                    borderColor: isSelSt ? '#C85C3E' : '#E6DCD2',
                                    backgroundColor: isSelSt ? '#FFF5EE' : '#FAF7F2',
                                  }}
                                >
                                  <Text style={{ fontSize: 12, fontWeight: isSelSt ? '800' : '600', color: isSelSt ? '#9E3F2B' : '#3D2D27' }}>
                                    {st.name}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </>
                      )}
                    </View>
                  )}

                  <Text style={[styles.couponLabel, { marginBottom: 8 }]}>
                    {selectedScope === 'chapter' ? '3. Choose Subject & Chapter to Unlock' : '3. Choose Subject to Unlock'}
                  </Text>
                  {loadingSubjects ? (
                    <ActivityIndicator size="small" color="#C85C3E" style={{ marginVertical: 14 }} />
                  ) : subjects.length === 0 ? (
                    <View style={styles.couponCard}>
                      <Text style={{ fontSize: 12, color: '#76645B' }}>
                        No subjects found for this Board & Class. Please pick another Board or Class above.
                      </Text>
                    </View>
                  ) : (
                    <View style={styles.subjectList}>
                      {subjects.map((sub) => {
                        const sId = sub.id || (sub as any)._id;
                        const isSel = String(sId) === String(selectedSubjectId);
                        const subUnlocked = isSubjectUnlocked(sId);

                        return (
                          <Pressable
                            key={String(sId)}
                            onPress={() => {
                              setSelectedSubjectId(sId);
                              setSelectedChapterId(null);
                            }}
                            style={[styles.subjectCard, isSel && styles.subjectCardSelected]}
                          >
                            <View style={styles.subjectInfo}>
                              <View
                                style={[
                                  styles.subjectIconBg,
                                  subUnlocked ? { backgroundColor: '#ECFDF5' } : { backgroundColor: '#FFF5EE' },
                                ]}
                              >
                                <Ionicons
                                  name={subUnlocked ? 'book' : 'book-outline'}
                                  size={18}
                                  color={subUnlocked ? '#10B981' : '#C85C3E'}
                                />
                              </View>
                              <View style={{ flex: 1, marginLeft: 10 }}>
                                <Text style={[styles.subjectName, isSel && { color: '#9E3F2B', fontWeight: '800' }]}>
                                  {sub.name}
                                </Text>
                                <Text style={styles.subjectCode}>Code: {sub.code || 'N/A'}</Text>
                              </View>
                            </View>
                            {isSel && <Ionicons name="checkmark-circle" size={18} color="#C85C3E" />}
                          </Pressable>
                        );
                      })}
                    </View>
                  )}

                  {selectedScope === 'chapter' && (
                    <View style={{ marginTop: 14 }}>
                      <Text style={[styles.couponLabel, { marginBottom: 8 }]}>Choose Chapter to Unlock</Text>
                      {loadingChapters ? (
                        <ActivityIndicator size="small" color="#C85C3E" style={{ marginVertical: 10 }} />
                      ) : chapters.length === 0 ? (
                        <Text style={{ fontSize: 12, color: '#76645B' }}>No chapters found for this subject.</Text>
                      ) : (
                        <View style={styles.subjectList}>
                          {chapters.map((ch) => {
                            const cId = ch.id || (ch as any)._id;
                            const isSelCh = String(cId) === String(selectedChapterId);
                            return (
                              <Pressable
                                key={String(cId)}
                                onPress={() => setSelectedChapterId(cId)}
                                style={[styles.subjectCard, isSelCh && styles.subjectCardSelected]}
                              >
                                <Text style={[styles.subjectName, { flex: 1 }, isSelCh && { color: '#9E3F2B', fontWeight: '800' }]}>
                                  {ch.name}
                                </Text>
                                {isSelCh && <Ionicons name="checkmark-circle" size={18} color="#C85C3E" />}
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  )}
                </View>
              )}

              {/* Coupon Code Section */}
              <View style={styles.couponCard}>
                <Text style={styles.couponLabel}>Have a Promo or Coupon Code?</Text>
                <View style={styles.couponInputRow}>
                  <TextInput
                    style={styles.couponInput}
                    placeholder="e.g. STUDENT10, EXAMPRO"
                    value={promoCode}
                    onChangeText={setPromoCode}
                    autoCapitalize="characters"
                  />
                  <Pressable style={styles.couponBtn} onPress={handleApplyPromo}>
                    <Text style={styles.couponBtnText}>Apply</Text>
                  </Pressable>
                </View>
                {promoMessage && (
                  <Text
                    style={[
                      styles.promoMessage,
                      promoMessage.type === 'success' ? { color: '#059669' } : { color: '#DC2626' },
                    ]}
                  >
                    {promoMessage.text}
                  </Text>
                )}
              </View>

              {/* Order Summary & Pay Button */}
              <View style={styles.summaryCard}>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Plan Base Price</Text>
                  <Text style={styles.summaryVal}>₹{basePrice}</Text>
                </View>
                {discountAmount > 0 && (
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, { color: '#059669' }]}>
                      Coupon Discount ({discountPercent}%)
                    </Text>
                    <Text style={[styles.summaryVal, { color: '#059669' }]}>-₹{discountAmount}</Text>
                  </View>
                )}
                <View style={styles.summaryDivider} />
                <View style={styles.summaryRow}>
                  <Text style={styles.totalLabel}>Total Payable</Text>
                  <Text style={[styles.totalAmount, finalPrice <= 0 && { color: '#059669' }]}>
                    {finalPrice <= 0 ? 'FREE (₹0)' : `₹${finalPrice}`}
                  </Text>
                </View>

                <Pressable
                  style={[
                    styles.checkoutBtn,
                    finalPrice <= 0 && { backgroundColor: '#059669' },
                    isProcessing && { opacity: 0.7 },
                  ]}
                  onPress={handleCheckout}
                  disabled={isProcessing}
                >
                  {isProcessing ? (
                    <ActivityIndicator size="small" color="#FFF" />
                  ) : finalPrice <= 0 ? (
                    <>
                      <Ionicons name="sparkles-outline" size={20} color="#FFF" />
                      <Text style={styles.checkoutBtnText}>
                        Activate Free Starter Plan
                      </Text>
                    </>
                  ) : (
                    <>
                      <Ionicons name="card-outline" size={20} color="#FFF" />
                      <Text style={styles.checkoutBtnText}>
                        Pay ₹{finalPrice} with Razorpay
                      </Text>
                    </>
                  )}
                </Pressable>
                <Text style={styles.securityNote}>
                  <Ionicons name="shield-checkmark" size={12} color="#8B786B" />{' '}
                  {finalPrice <= 0
                    ? 'Instant 1-time Free Starter activation · No card or UPI required'
                    : '100% Secure 256-Bit SSL Encrypted Checkout via Razorpay'}
                </Text>

                {pendingOrderId && (
                  <Pressable
                    onPress={async () => {
                      setCheckingPending(true);
                      try {
                        const res = await subscriptionApi.checkOrder(pendingOrderId);
                        if (res?.paid) {
                          await refreshSubscription();
                          setPendingOrderId(null);
                          setPaymentSuccess({
                            subjectName: getScopeSummaryLabel(),
                            planName: selectedPlan?.name || 'Subscription Plan',
                            amount: finalPrice,
                          });
                        } else if (res?.failed) {
                          setPendingOrderId(null);
                          Alert.alert('Razorpay Payment Declined', res.failureReason || 'Payment failed on Razorpay.');
                        } else {
                          Alert.alert('Still Pending', 'Razorpay has not confirmed this payment yet. If paid via UPI, wait a few seconds and tap again.');
                        }
                      } catch (e: any) {
                        Alert.alert('Error', e?.message || 'Could not check payment status.');
                      } finally {
                        setCheckingPending(false);
                      }
                    }}
                    disabled={checkingPending}
                    style={{
                      marginTop: 12,
                      paddingVertical: 10,
                      paddingHorizontal: 14,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: '#C85C3E',
                      backgroundColor: '#FFF5EE',
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                    }}
                  >
                    {checkingPending ? (
                      <ActivityIndicator size="small" color="#C85C3E" />
                    ) : (
                      <>
                        <Ionicons name="refresh-circle-outline" size={18} color="#C85C3E" />
                        <Text style={{ color: '#9E3F2B', fontWeight: '700', fontSize: 13 }}>
                          Already Paid? Verify Payment Status
                        </Text>
                      </>
                    )}
                  </Pressable>
                )}
              </View>
            </View>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 16,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 20,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center' },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { color: '#FFF', fontSize: 18, fontWeight: '800' },
  headerSubtitle: { color: '#FED7AA', fontSize: 12, marginTop: 2, fontWeight: '500' },
  scrollBody: { padding: 16 },
  desktopScrollBody: { maxWidth: 1100, alignSelf: 'center', width: '100%', padding: 28 },
  container: { gap: 20 },
  desktopRow: { flexDirection: 'row', alignItems: 'flex-start' },
  colLeft: { flex: 1 },
  desktopColLeft: { flex: 0.9, marginRight: 20 },
  colRight: { flex: 1.1 },
  desktopColRight: { flex: 1.1 },
  sectionHeading: { fontSize: 17, fontWeight: '800', color: '#3D2D27', marginBottom: 4 },
  sectionSub: { fontSize: 13, color: '#76645B', marginBottom: 14 },
  subjectList: { gap: 10 },
  subjectCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 14,
    borderRadius: 16,
    backgroundColor: '#FFF',
    borderWidth: 1.5,
    borderColor: '#E6DCD2',
  },
  subjectCardSelected: {
    borderColor: '#C85C3E',
    backgroundColor: '#FFF8F4',
  },
  subjectInfo: { flexDirection: 'row', alignItems: 'center', flex: 1 },
  subjectIconBg: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subjectName: { fontSize: 14, fontWeight: '700', color: '#3D2D27' },
  subjectCode: { fontSize: 11, color: '#8B786B', marginTop: 2 },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  statusBadgeText: { fontSize: 10, fontWeight: '700' },
  alreadyUnlockedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    padding: 12,
    borderRadius: 12,
    marginBottom: 16,
  },
  alreadyUnlockedText: { color: '#065F46', fontSize: 12, flex: 1, fontWeight: '600', lineHeight: 17 },
  plansContainer: { gap: 12, marginBottom: 16 },
  planCard: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1.5,
    borderColor: '#E6DCD2',
  },
  planCardSelected: {
    borderColor: '#C85C3E',
    backgroundColor: '#FFF9F5',
  },
  planHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 },
  planName: { fontSize: 15, fontWeight: '800', color: '#3D2D27' },
  planDesc: { fontSize: 12, color: '#76645B', marginTop: 4, lineHeight: 16 },
  planPriceWrap: { flexDirection: 'row', alignItems: 'flex-start', marginLeft: 10 },
  planCurrency: { fontSize: 14, fontWeight: '700', color: '#C85C3E', marginTop: 2 },
  planPrice: { fontSize: 24, fontWeight: '900', color: '#C85C3E' },
  planFeatures: { gap: 6, marginVertical: 10, borderTopWidth: 1, borderTopColor: '#F2ECE4', paddingTop: 10 },
  featureItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  featureText: { fontSize: 12, color: '#4B3F39', fontWeight: '500' },
  selectRadioRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  radioCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: '#D4C5B9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioCircleSelected: { borderColor: '#C85C3E' },
  radioInner: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#C85C3E' },
  selectRadioText: { fontSize: 12, color: '#8B786B' },
  couponCard: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E6DCD2',
    marginBottom: 16,
  },
  couponLabel: { fontSize: 13, fontWeight: '700', color: '#3D2D27', marginBottom: 8 },
  couponInputRow: { flexDirection: 'row', gap: 8 },
  couponInput: {
    flex: 1,
    backgroundColor: '#FAF7F2',
    borderWidth: 1,
    borderColor: '#E6DCD2',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 13,
    fontWeight: '700',
    color: '#3D2D27',
  },
  couponBtn: {
    backgroundColor: '#3D2D27',
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  couponBtnText: { color: '#FFF', fontWeight: '700', fontSize: 12 },
  promoMessage: { fontSize: 11, fontWeight: '700', marginTop: 6 },
  summaryCard: {
    backgroundColor: '#FFF',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#E6DCD2',
  },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 },
  summaryLabel: { fontSize: 13, color: '#76645B' },
  summaryVal: { fontSize: 14, fontWeight: '700', color: '#3D2D27' },
  summaryDivider: { height: 1, backgroundColor: '#E6DCD2', marginVertical: 8 },
  totalLabel: { fontSize: 15, fontWeight: '800', color: '#3D2D27' },
  totalAmount: { fontSize: 20, fontWeight: '900', color: '#C85C3E' },
  checkoutBtn: {
    backgroundColor: '#C85C3E',
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 14,
  },
  checkoutBtnText: { color: '#FFF', fontSize: 15, fontWeight: '800' },
  securityNote: { fontSize: 10, color: '#8B786B', textAlign: 'center', marginTop: 10 },
  successCard: {
    backgroundColor: '#FFF',
    borderRadius: 24,
    padding: 30,
    alignItems: 'center',
    maxWidth: 500,
    alignSelf: 'center',
    width: '100%',
    borderWidth: 1,
    borderColor: '#E6DCD2',
  },
  successIconWrap: { marginBottom: 16 },
  successTitle: { fontSize: 22, fontWeight: '900', color: '#10B981', marginBottom: 8 },
  successDesc: { fontSize: 14, color: '#4B3F39', textAlign: 'center', lineHeight: 20, marginBottom: 20 },
  successReceipt: { width: '100%', backgroundColor: '#F8F4EE', padding: 16, borderRadius: 12, marginBottom: 20 },
  receiptRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  receiptLabel: { fontSize: 13, color: '#76645B' },
  receiptValue: { fontSize: 13, fontWeight: '700', color: '#3D2D27' },
  actionBtn: {
    width: '100%',
    backgroundColor: '#C85C3E',
    borderRadius: 14,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  actionBtnText: { color: '#FFF', fontSize: 15, fontWeight: '800' },
});

