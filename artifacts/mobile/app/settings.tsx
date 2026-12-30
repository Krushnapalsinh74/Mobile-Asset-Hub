import { useQueryClient } from '@tanstack/react-query';
import { BottomTabBar, BOTTOM_TAB_INNER_HEIGHT } from '@/components/BottomTabBar';
import { DesktopHeaderNav } from '@/components/DesktopHeaderNav';
import { useApp } from '@/context/AppContext';
import { useColors } from '@/hooks/useColors';
import { useAppSettings } from '@/hooks/useAppSettings';
import { useUserProfile } from '@/hooks/useUserProfile';
import { LANGUAGES, MAX_PREFERRED_LANGUAGES, normalizePreferredLanguages } from '@/services/translate';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function SettingsScreen() {
  const {
    studentName,
    studentEmail,
    boardName,
    standardName,
    preferredLanguages,
    setPreferredLanguages,
    isPremium,
    subscriptionStatus,
    refreshSubscription,
    clearBoardAndStandard,
    clearAll,
  } = useApp();
  const queryClient = useQueryClient();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && width >= 860;
  const { razorpayKey, aiApiKey, appName } = useAppSettings();
  const { profile } = useUserProfile(studentEmail);

  const activeLanguages = normalizePreferredLanguages(
    preferredLanguages.length > 0 ? preferredLanguages : profile?.preferredLanguages,
  );
  const activeLanguagesLabel = activeLanguages.length > 0
    ? activeLanguages.map((code) => LANGUAGES.find((l) => l.code === code)?.name ?? code).join(' & ')
    : 'All Languages (tap to set max 2)';

  const handleToggleLanguage = async (code: string) => {
    Haptics.selectionAsync();
    const current = activeLanguages;
    let next: string[];
    if (current.includes(code)) {
      if (current.length <= 1) return;
      next = current.filter((c) => c !== code);
    } else if (current.length >= MAX_PREFERRED_LANGUAGES) {
      next = [current[1]!, code];
    } else {
      next = [...current, code];
    }
    await setPreferredLanguages(next).catch(() => {});
  };

  const renderLanguageSelector = (textCol: string, mutedCol: string, borderCol: string) => (
    <View style={{ padding: 16, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
          <View style={[styles.listIconBg, { backgroundColor: '#FFF3EA' }]}>
            <Ionicons name="language-outline" size={18} color="#C85C3E" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.listTitle, { color: textCol }]}>
              Preferred Languages ({activeLanguages.length}/{MAX_PREFERRED_LANGUAGES} max)
            </Text>
            <Text style={[styles.listSub, { color: mutedCol }]}>
              Shown in Tests, PDFs & AI Tutor
            </Text>
          </View>
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
        {LANGUAGES.map((lang) => {
          const isSel = activeLanguages.includes(lang.code);
          return (
            <Pressable
              key={lang.code}
              onPress={() => handleToggleLanguage(lang.code)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: isSel ? '#C85C3E' : borderCol,
                backgroundColor: isSel ? '#FFF0E8' : 'transparent',
              }}
            >
              <Text style={{ fontSize: 11.5, fontWeight: isSel ? '700' : '500', color: isSel ? '#9E3F2B' : textCol }}>
                {lang.native} ({lang.name})
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  const sub = subscriptionStatus?.subscription;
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
  const usedCount = sub?.questionsUsed ?? 0;
  const limitCount = sub?.questionLimit ?? null;
  const remCount = sub?.questionsRemaining ?? null;
  const usagePct = limitCount && limitCount > 0 ? Math.min(100, Math.round((usedCount / limitCount) * 100)) : 0;

  const displayName = profile?.name ?? studentName ?? 'Student';
  const displayEmail = profile?.email ?? studentEmail ?? '';
  const initials = displayName.trim().split(/\s+/).map((w: string) => w[0]).slice(0, 2).join('').toUpperCase();

  const handleClearData = () => {
    const doSignOut = async () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      await clearAll();
      queryClient.clear();
      router.replace('/login' as any);
    };
    if (Platform.OS === 'web') {
      if (window.confirm('This will sign you out and clear all saved data. Continue?')) doSignOut();
    } else {
      Alert.alert('Clear All Data', 'This will sign you out and clear all saved data.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Clear & Sign Out', style: 'destructive', onPress: doSignOut },
      ]);
    }
  };

  const handleChangeBoard = () => {
    const doChange = async () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await clearBoardAndStandard();
      queryClient.removeQueries({ queryKey: ['user-profile'] });
      queryClient.removeQueries({ queryKey: ['subjects'] });
      router.replace('/onboarding' as any);
    };
    if (Platform.OS === 'web') {
      if (window.confirm('This will clear your board and class selection so you can pick again. Continue?')) doChange();
    } else {
      Alert.alert('Change Board / Class', 'This will clear your current board and class so you can pick again.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Change', onPress: doChange },
      ]);
    }
  };

  const handlePayment = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push('/payment' as any);
  };

  const topPad = insets.top + (Platform.OS === 'web' ? 20 : 0);
  const tabBarHeight = BOTTOM_TAB_INNER_HEIGHT + insets.bottom + (Platform.OS === 'web' ? 12 : 0);

  const ACTIONS = [
    { bg: '#FFF7ED', border: '#FED7AA', iconBg: '#FFEDD5', icon: 'star', color: '#F59E0B', title: isPremium ? 'Manage Plan' : 'Unlock Plan', sub: isPremium ? 'View quota or upgrade' : 'Buy question access', onPress: handlePayment },
    { bg: '#EFF6FF', border: '#BFDBFE', iconBg: '#DBEAFE', icon: 'bar-chart', color: '#3B82F6', title: 'View Progress', sub: 'Test analytics & report', onPress: () => router.push('/history' as any) },
    { bg: '#FAF5FF', border: '#E9D5FF', iconBg: '#F3E8FF', icon: 'document-text', color: '#8B5CF6', title: 'Report Card', sub: 'Official transcript', onPress: () => router.push('/report-card' as any) },
    { bg: '#F0FDF4', border: '#BBF7D0', iconBg: '#DCFCE7', icon: 'bookmark', color: '#10B981', title: 'Bookmarks', sub: 'Review saved Qs', onPress: () => router.push('/saved' as any) },
  ] as const;

  const renderPlanCard = (cardBg: string, borderCol: string, textCol: string, mutedCol: string) => (
    <View style={{ backgroundColor: cardBg, borderColor: borderCol, borderWidth: 1, borderRadius: 18, padding: 16, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="card-outline" size={18} color="#C85C3E" />
          <Text style={{ fontSize: 15, fontWeight: '800', color: textCol }}>Subscription & Quota (Verified)</Text>
        </View>
        <View style={{
          paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999,
          backgroundColor: isPremium ? '#D1FAE5' : '#FEE2E2',
        }}>
          <Text style={{ fontSize: 11, fontWeight: '800', color: isPremium ? '#065F46' : '#991B1B' }}>
            {isPremium ? 'ACTIVE' : subscriptionStatus?.isQuotaExhausted ? 'EXHAUSTED' : subscriptionStatus?.isExpired ? 'EXPIRED' : 'UNPAID'}
          </Text>
        </View>
      </View>

      {sub ? (
        <>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontSize: 14, fontWeight: '700', color: textCol }}>{sub.planName}</Text>
            <Pressable onPress={() => refreshSubscription().catch(() => {})}>
              <Ionicons name="refresh-outline" size={16} color="#C85C3E" />
            </Pressable>
          </View>
          {limitCount && limitCount > 0 ? (
            <View style={{ gap: 4 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ fontSize: 12, color: mutedCol }}>Questions Used</Text>
                <Text style={{ fontSize: 12, fontWeight: '700', color: textCol }}>
                  {usedCount} / {limitCount} ({remCount ?? 0} remaining)
                </Text>
              </View>
              <View style={{ height: 7, borderRadius: 999, backgroundColor: '#EFE6DC', overflow: 'hidden' }}>
                <View style={{ width: `${usagePct}%` as any, height: '100%', backgroundColor: usagePct >= 90 ? '#DC2626' : '#C85C3E' }} />
              </View>
            </View>
          ) : (
            <Text style={{ fontSize: 12, color: mutedCol }}>Questions Used: {usedCount} (Unlimited)</Text>
          )}
          <View style={{ gap: 4, paddingTop: 6, borderTopWidth: 1, borderTopColor: borderCol }}>
            <Text style={{ fontSize: 11, color: mutedCol }}>Purchased: {formatDateTime(sub.purchasedAt || sub.activatedAt)}</Text>
            <Text style={{ fontSize: 11, color: mutedCol }}>Expires: {sub.expireAt ? formatDateTime(sub.expireAt) : 'Lifetime'}</Text>
            <Text style={{ fontSize: 11, color: mutedCol }}>Last Used: {formatDateTime(sub.lastUsedAt)}</Text>
          </View>
        </>
      ) : (
        <Text style={{ fontSize: 12, color: mutedCol }}>
          No paid plan found in the database. Purchase a plan to unlock subjects & questions.
        </Text>
      )}

      <Pressable
        onPress={handlePayment}
        style={{ backgroundColor: '#C85C3E', borderRadius: 12, paddingVertical: 10, alignItems: 'center', marginTop: 4 }}
      >
        <Text style={{ color: '#FFF', fontSize: 13, fontWeight: '800' }}>
          {isPremium ? 'Upgrade or Extend Plan' : 'Buy Subscription Plan'}
        </Text>
      </Pressable>
    </View>
  );

  /* ─── DESKTOP ─── */
  if (isDesktop) {
    return (
      <View style={{ flex: 1, backgroundColor: '#FBF8F4' }}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.desktopScroll}>
          <DesktopHeaderNav activeTab="settings" />
          <View style={styles.desktopTitleRow}>
            <Ionicons name="person-circle-outline" size={26} color="#C85C3E" />
            <Text style={styles.desktopPageTitle}>Settings & Profile</Text>
          </View>
          <View style={styles.desktopBento}>
            {/* LEFT */}
            <View style={styles.desktopCol}>
              <View style={styles.bentoCard}>
                <View style={styles.profileRow}>
                  <View style={styles.avatarCircle}><Text style={styles.avatarText}>{initials}</Text></View>
                  <View style={styles.profileInfo}>
                    <Text style={styles.profileName}>{displayName}</Text>
                    {displayEmail ? <Text style={styles.profileEmail}>{displayEmail}</Text> : null}
                  </View>
                </View>
                <View style={styles.pillsRow}>
                  <View style={styles.infoPill}><Ionicons name="book-outline" size={13} color="#C85C3E" /><Text style={styles.infoPillText}>{standardName || profile?.standardName || 'Not Selected'}</Text></View>
                  <View style={styles.infoPill}><Ionicons name="school-outline" size={13} color="#C85C3E" /><Text style={styles.infoPillText} numberOfLines={2}>{boardName || profile?.boardName || 'Not Selected'}</Text></View>
                  <View style={styles.infoPill}><Ionicons name="language-outline" size={13} color="#C85C3E" /><Text style={styles.infoPillText} numberOfLines={1}>{activeLanguagesLabel}</Text></View>
                </View>
                <View style={[styles.quoteBanner, { marginTop: 14 }]}>
                  <View style={{ flex: 1, paddingRight: 32 }}><Text style={styles.quoteText}>&ldquo;Consistent learning today leads to brighter tomorrows.&rdquo;</Text></View>
                  <View style={styles.quoteIconWrap}><Ionicons name="leaf" size={24} color="#4F936C" /></View>
                </View>
              </View>
              <View style={styles.bentoCard}>
                <View style={styles.cardHeaderRow}><Ionicons name="shield-checkmark-outline" size={18} color="#C85C3E" /><Text style={styles.cardTitle}>Account</Text></View>
                <Pressable style={styles.listItem} onPress={handleClearData}>
                  <View style={[styles.listIconBg, { backgroundColor: '#FEE2E2' }]}><Ionicons name="log-out-outline" size={18} color="#EF4444" /></View>
                  <View style={styles.listInfo}><Text style={[styles.listTitle, { color: '#EF4444' }]}>Sign Out</Text><Text style={styles.listSub}>Log out and switch account</Text></View>
                  <Ionicons name="chevron-forward" size={16} color="#CBD5E1" />
                </Pressable>
              </View>
              {renderPlanCard('#FFFDF9', '#E8DFD5', '#3D2D27', '#76645B')}
            </View>
            {/* RIGHT */}
            <View style={styles.desktopCol}>
              <View style={styles.bentoCard}>
                <View style={styles.cardHeaderRow}><Ionicons name="flash-outline" size={18} color="#C85C3E" /><Text style={styles.cardTitle}>Quick Actions</Text></View>
                <View style={styles.desktopActionsGrid}>
                  {ACTIONS.map((item) => (
                    <Pressable key={item.title} style={[styles.actionCard, { backgroundColor: item.bg, borderColor: item.border }]} onPress={item.onPress}>
                      <View style={styles.actionTop}><View style={[styles.actionIconBg, { backgroundColor: item.iconBg }]}><Ionicons name={item.icon as any} size={18} color={item.color} /></View><Ionicons name="chevron-forward" size={16} color="#A49186" /></View>
                      <Text style={styles.actionCardTitle}>{item.title}</Text><Text style={styles.actionCardSub}>{item.sub}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              <View style={styles.bentoCard}>
                <View style={styles.cardHeaderRow}><Ionicons name="settings-outline" size={18} color="#C85C3E" /><Text style={styles.cardTitle}>App Configuration</Text></View>
                <View style={styles.listCard}>
                  <View style={styles.listItem}><View style={[styles.listIconBg,{backgroundColor:'#FFEDD5'}]}><Ionicons name="git-network-outline" size={18} color="#F97316"/></View><View style={styles.listInfo}><Text style={styles.listTitle}>AI Engine</Text><Text style={styles.listSub}>{aiApiKey?'Configured & Active':'Default Service'}</Text></View><Ionicons name="checkmark-circle" size={16} color="#10B981"/></View>
                  <View style={styles.divider}/>
                  <View style={styles.listItem}><View style={[styles.listIconBg,{backgroundColor:'#FFEDD5'}]}><Ionicons name="card-outline" size={18} color="#F97316"/></View><View style={styles.listInfo}><Text style={styles.listTitle}>Payment Gateway</Text><Text style={styles.listSub}>{razorpayKey?'Razorpay Enabled':'Simulated Gateway'}</Text></View><Ionicons name="checkmark-circle" size={16} color="#10B981"/></View>
                  <View style={styles.divider}/>
                  <View style={styles.listItem}><View style={[styles.listIconBg,{backgroundColor:'#EDE9FE'}]}><Ionicons name="settings-outline" size={18} color="#8B5CF6"/></View><View style={styles.listInfo}><Text style={styles.listTitle}>App Platform</Text><Text style={styles.listSub}>{appName||'Knowledge Park'}</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></View>
                </View>
              </View>
              <View style={styles.bentoCard}>
                <View style={styles.cardHeaderRow}><Ionicons name="school-outline" size={18} color="#C85C3E"/><Text style={styles.cardTitle}>Academic Board & Standard</Text></View>
                <View style={styles.listCard}>
                  <Pressable style={styles.listItem} onPress={handleChangeBoard}><View style={[styles.listIconBg,{backgroundColor:'#EFF6FF'}]}><Ionicons name="school" size={18} color="#C85C3E"/></View><View style={styles.listInfo}><Text style={styles.listTitle}>Educational Board</Text><Text style={styles.listSub}>{boardName || profile?.boardName || 'Not Selected (Tap to Choose)'}</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></Pressable>
                  <View style={styles.divider}/>
                  <Pressable style={styles.listItem} onPress={handleChangeBoard}><View style={[styles.listIconBg,{backgroundColor:'#EFF6FF'}]}><Ionicons name="layers" size={18} color="#C85C3E"/></View><View style={styles.listInfo}><Text style={styles.listTitle}>Class / Grade</Text><Text style={styles.listSub}>{standardName || profile?.standardName || 'Not Selected (Tap to Choose)'}</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></Pressable>
                  <View style={styles.divider}/>
                  {renderLanguageSelector('#3D2D27', '#76645B', '#E8DFD5')}
                </View>
              </View>
            </View>
          </View>
        </ScrollView>
      </View>
    );
  }

  /* ─── MOBILE ─── */
  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <LinearGradient colors={['#7E3B29', '#A24831', '#C85C3E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={[styles.header, { paddingTop: topPad + 12 }]}>
        <View style={styles.headerInner}>
          <Pressable onPress={() => { if (router.canGoBack()) router.back(); else router.replace('/subjects' as any); }} style={styles.backCircle} accessibilityLabel="Go back"><Ionicons name="arrow-back" size={18} color="#FFF" /></Pressable>
          <Text style={styles.headerTitle}>Settings & Profile</Text>
          <View style={{ width: 38 }} />
        </View>
      </LinearGradient>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: tabBarHeight + 24, flexGrow: 1 }}>
        <View style={styles.container}>
          <View style={[styles.profileSection, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.profileCard}>
              <View style={styles.profileRow}>
                <View style={styles.avatarCircle}><Text style={styles.avatarText}>{initials}</Text></View>
                <View style={styles.profileInfo}>
                  <Text style={[styles.profileName, { color: colors.text }]} numberOfLines={1}>{displayName}</Text>
                  {displayEmail ? <Text style={[styles.profileEmail, { color: colors.mutedForeground }]} numberOfLines={1}>{displayEmail}</Text> : null}
                </View>
              </View>
              <View style={styles.pillsRow}>
                <View style={[styles.infoPill, { backgroundColor: colors.background, borderColor: colors.border }]}><Ionicons name="book-outline" size={13} color="#C85C3E" /><Text style={[styles.infoPillText, { color: colors.text }]} numberOfLines={1}>{standardName || profile?.standardName || 'Not Selected'}</Text></View>
                <View style={[styles.infoPill, { backgroundColor: colors.background, borderColor: colors.border }]}><Ionicons name="school-outline" size={13} color="#C85C3E" /><Text style={[styles.infoPillText, { color: colors.text }]} numberOfLines={1}>{boardName || profile?.boardName || 'Not Selected'}</Text></View>
                <View style={[styles.infoPill, { backgroundColor: colors.background, borderColor: colors.border }]}><Ionicons name="language-outline" size={13} color="#C85C3E" /><Text style={[styles.infoPillText, { color: colors.text }]} numberOfLines={1}>{activeLanguagesLabel}</Text></View>
              </View>
            </View>
            <View style={styles.quoteBanner}><View style={{ flex: 1, paddingRight: 40 }}><Text style={styles.quoteText}>&ldquo;Consistent learning today leads to brighter tomorrows.&rdquo;</Text></View><View style={styles.quoteIconWrap}><Ionicons name="leaf" size={28} color="#4F936C" /></View></View>
          </View>
          {renderPlanCard(colors.card, colors.border, colors.text, colors.mutedForeground)}
          <View style={styles.sectionWrap}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Quick Actions</Text>
            <View style={styles.gridRow}>
              {ACTIONS.map((item) => (
                <Pressable key={item.title} style={[styles.actionCard, { backgroundColor: item.bg, borderColor: item.border, flexBasis: '48%' }]} onPress={item.onPress}>
                  <View style={styles.actionTop}><View style={[styles.actionIconBg, { backgroundColor: item.iconBg }]}><Ionicons name={item.icon as any} size={18} color={item.color} /></View><Ionicons name="chevron-forward" size={16} color="#A49186" /></View>
                  <Text style={styles.actionCardTitle}>{item.title}</Text><Text style={styles.actionCardSub}>{item.sub}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <View style={styles.sectionWrap}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>App Configuration</Text>
            <View style={[styles.listCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={styles.listItem}><View style={[styles.listIconBg,{backgroundColor:'#FFEDD5'}]}><Ionicons name="git-network-outline" size={18} color="#F97316"/></View><View style={styles.listInfo}><Text style={[styles.listTitle,{color:colors.text}]}>AI Engine</Text><Text style={[styles.listSub,{color:colors.mutedForeground}]}>{aiApiKey?'Configured & Active':'Default Service'}</Text></View><Ionicons name="checkmark-circle" size={16} color="#10B981"/></View>
              <View style={[styles.divider,{backgroundColor:colors.border}]}/>
              <View style={styles.listItem}><View style={[styles.listIconBg,{backgroundColor:'#FFEDD5'}]}><Ionicons name="card-outline" size={18} color="#F97316"/></View><View style={styles.listInfo}><Text style={[styles.listTitle,{color:colors.text}]}>Payment Gateway</Text><Text style={[styles.listSub,{color:colors.mutedForeground}]}>{razorpayKey?'Razorpay Enabled':'Simulated Gateway'}</Text></View><Ionicons name="checkmark-circle" size={16} color="#10B981"/></View>
              <View style={[styles.divider,{backgroundColor:colors.border}]}/>
              <View style={styles.listItem}><View style={[styles.listIconBg,{backgroundColor:'#EDE9FE'}]}><Ionicons name="settings-outline" size={18} color="#8B5CF6"/></View><View style={styles.listInfo}><Text style={[styles.listTitle,{color:colors.text}]}>App Platform</Text><Text style={[styles.listSub,{color:colors.mutedForeground}]}>{appName||'Knowledge Park'}</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></View>
            </View>
          </View>
          <View style={styles.sectionWrap}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Academic Board & Standard</Text>
            <View style={[styles.listCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Pressable style={styles.listItem} onPress={handleChangeBoard}><View style={[styles.listIconBg,{backgroundColor:'#EFF6FF'}]}><Ionicons name="school" size={18} color="#C85C3E"/></View><View style={styles.listInfo}><Text style={[styles.listTitle,{color:colors.text}]}>Educational Board</Text><Text style={[styles.listSub,{color:colors.mutedForeground}]}>{boardName || profile?.boardName || 'Not Selected (Tap to Choose)'}</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></Pressable>
              <View style={[styles.divider,{backgroundColor:colors.border}]}/>
              <Pressable style={styles.listItem} onPress={handleChangeBoard}><View style={[styles.listIconBg,{backgroundColor:'#EFF6FF'}]}><Ionicons name="layers" size={18} color="#C85C3E"/></View><View style={styles.listInfo}><Text style={[styles.listTitle,{color:colors.text}]}>Class / Grade</Text><Text style={[styles.listSub,{color:colors.mutedForeground}]}>{standardName || profile?.standardName || 'Not Selected (Tap to Choose)'}</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></Pressable>
              <View style={[styles.divider,{backgroundColor:colors.border}]}/>
              {renderLanguageSelector(colors.text, colors.mutedForeground, colors.border)}
            </View>
          </View>
          <View style={styles.sectionWrap}>
            <Text style={[styles.sectionTitle, { color: colors.text }]}>Account</Text>
            <View style={[styles.listCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Pressable style={styles.listItem} onPress={handleClearData}><View style={[styles.listIconBg,{backgroundColor:'#FEE2E2'}]}><Ionicons name="log-out-outline" size={18} color="#EF4444"/></View><View style={styles.listInfo}><Text style={[styles.listTitle,{color:'#EF4444'}]}>Sign Out</Text><Text style={[styles.listSub,{color:colors.mutedForeground}]}>Log out and switch account</Text></View><Ionicons name="chevron-forward" size={16} color="#CBD5E1"/></Pressable>
            </View>
          </View>
        </View>
      </ScrollView>
      <BottomTabBar activeTab="settings" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  desktopScroll: { padding: 32, paddingBottom: 48, minHeight: '100%' as any },
  desktopTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 20 },
  desktopPageTitle: { fontSize: 22, fontWeight: '800', color: '#3D2D27' },
  desktopBento: { flexDirection: 'row', gap: 20, alignItems: 'flex-start' },
  desktopCol: { flex: 1, gap: 16 },
  bentoCard: { borderRadius: 20, borderWidth: 1, padding: 20, backgroundColor: '#FFFDF9', borderColor: '#E8DFD5', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.04, shadowRadius: 8, elevation: 2 },
  cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 16 },
  cardTitle: { fontSize: 15, fontWeight: '800', color: '#3D2D27' },
  desktopActionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  header: { paddingHorizontal: 16, paddingBottom: 20, borderBottomLeftRadius: 24, borderBottomRightRadius: 24 },
  headerInner: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  backCircle: { width: 38, height: 38, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center', ...(Platform.OS === 'web' ? { cursor: 'pointer' as any } : {}) },
  headerTitle: { fontSize: 20, fontWeight: '800', color: '#FFF' },
  container: { width: '100%', paddingHorizontal: 16, paddingTop: 16, gap: 20 },
  sectionWrap: { gap: 10 },
  sectionTitle: { fontSize: 14, fontWeight: '800', marginLeft: 4 },
  profileSection: { borderRadius: 22, padding: 18, borderWidth: 1, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.03, shadowRadius: 8, elevation: 2 },
  profileCard: { marginBottom: 14 },
  profileRow: { flexDirection: 'row', alignItems: 'center' },
  avatarCircle: { width: 52, height: 52, borderRadius: 26, backgroundColor: '#C85C3E', alignItems: 'center', justifyContent: 'center', marginRight: 14 },
  avatarText: { color: '#FFF', fontSize: 20, fontWeight: '800' },
  profileInfo: { flex: 1 },
  profileName: { fontSize: 18, fontWeight: '800', marginBottom: 2, color: '#3D2D27' },
  profileEmail: { fontSize: 12, color: '#76645B' },
  pillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  infoPill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 9, borderWidth: 1, backgroundColor: '#F5EEE5', borderColor: '#E4D5C8' },
  infoPillText: { fontSize: 11, fontWeight: '600', color: '#3D2D27' },
  quoteBanner: { flexDirection: 'row', backgroundColor: '#FDF3EE', borderRadius: 14, padding: 14, alignItems: 'center', borderWidth: 1, borderColor: '#FBE0D3' },
  quoteText: { fontSize: 12, fontStyle: 'italic', fontWeight: '700', color: '#6B382C', lineHeight: 18 },
  quoteIconWrap: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#ECFDF5', alignItems: 'center', justifyContent: 'center' },
  gridRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  actionCard: { flexGrow: 1, padding: 14, borderRadius: 16, borderWidth: 1, shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.03, shadowRadius: 4, elevation: 1, ...(Platform.OS === 'web' ? { cursor: 'pointer' as any } : {}) },
  actionTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  actionIconBg: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  actionCardTitle: { fontSize: 13, fontWeight: '800', color: '#3D2D27', marginBottom: 2 },
  actionCardSub: { fontSize: 11, color: '#76645B' },
  listCard: { borderRadius: 20, borderWidth: 1, overflow: 'hidden', borderColor: '#E8DFD5', backgroundColor: '#FFFDF9', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.02, shadowRadius: 6, elevation: 1 },
  listItem: { flexDirection: 'row', alignItems: 'center', padding: 16, gap: 14 },
  listIconBg: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  listInfo: { flex: 1 },
  listTitle: { fontSize: 13, fontWeight: '700', marginBottom: 2, color: '#3D2D27' },
  listSub: { fontSize: 11, color: '#76645B' },
  divider: { height: 1, marginLeft: 68, backgroundColor: '#E8DFD5' },
});
