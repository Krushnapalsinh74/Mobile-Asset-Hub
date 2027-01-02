import { eduApi } from '@/services/api';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

export interface ReportQuestionTarget {
  localKey?: string;
  questionId?: string | number | null;
  question: string;
  options?: string[];
  answer?: string;
  explanation?: string;
  subjectId?: string | number | null;
  subjectName?: string;
  chapterName?: string;
  topicName?: string;
  source?: string;
}

const REPORT_REASONS = [
  'Wrong Answer',
  'Typo / Translation Error',
  'Unclear Question',
  'Diagram / Formula Issue',
  'Duplicate Question',
  'Other',
];

interface ReportQuestionModalProps {
  visible: boolean;
  target: ReportQuestionTarget | null;
  onClose: () => void;
  onSubmitted?: (target: ReportQuestionTarget) => void;
}

export default function ReportQuestionModal({
  visible,
  target,
  onClose,
  onSubmitted,
}: ReportQuestionModalProps) {
  const [reason, setReason] = useState<string>(REPORT_REASONS[0]!);
  const [comment, setComment] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    if (visible) {
      setReason(REPORT_REASONS[0]!);
      setComment('');
      setErrorMsg('');
      setSubmitting(false);
    }
  }, [visible, target?.question]);

  const handleSubmit = async () => {
    if (!target) return;
    const cleanComment = comment.trim();
    if (cleanComment.length < 3) {
      setErrorMsg('Please describe what is wrong in this question (at least 3 characters).');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      await eduApi.flagQuestion({
        questionId: target.questionId ?? null,
        question: target.question,
        options: target.options,
        answer: target.answer,
        explanation: target.explanation,
        subjectId: target.subjectId ?? null,
        subjectName: target.subjectName,
        chapterName: target.chapterName,
        topicName: target.topicName,
        reason,
        comment: cleanComment,
        source: target.source || 'app',
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onSubmitted?.(target);
      onClose();
      if (Platform.OS === 'web') {
        window.alert('Question reported! Our team will review your feedback.');
      } else {
        Alert.alert('Report Submitted', 'Thank you! Our team will review this question.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to submit report right now. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible={visible && Boolean(target)}
      transparent
      animationType="fade"
      onRequestClose={() => !submitting && onClose()}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.backdrop}
      >
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.flagIconBadge}>
                <Ionicons name="flag" size={16} color="#DC2626" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>Flag / Report Question</Text>
                <Text style={styles.subtitle}>Let us know what is wrong in this question</Text>
              </View>
            </View>
            <Pressable
              onPress={() => !submitting && onClose()}
              style={styles.closeBtn}
              hitSlop={8}
            >
              <Ionicons name="close" size={20} color="#5C4C44" />
            </Pressable>
          </View>

          <ScrollView style={styles.bodyScroll} showsVerticalScrollIndicator={false}>
            {target?.question ? (
              <View style={styles.qPreviewBox}>
                <Text style={styles.qPreviewLabel}>Question Preview</Text>
                <Text style={styles.qPreviewText} numberOfLines={3}>
                  {target.question}
                </Text>
              </View>
            ) : null}

            <Text style={styles.fieldLabel}>Issue Category</Text>
            <View style={styles.reasonsWrap}>
              {REPORT_REASONS.map((item) => {
                const active = reason === item;
                return (
                  <Pressable
                    key={item}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setReason(item);
                    }}
                    style={[styles.reasonChip, active && styles.reasonChipActive]}
                  >
                    <Text style={[styles.reasonChipText, active && styles.reasonChipTextActive]}>
                      {item}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.fieldLabel}>What is wrong in this question? *</Text>
            <TextInput
              style={styles.textArea}
              value={comment}
              onChangeText={(txt) => {
                setComment(txt);
                if (errorMsg) setErrorMsg('');
              }}
              placeholder="Explain the mistake (e.g. Correct answer should be Option B, typo in equation, wrong translation...)"
              placeholderTextColor="#9CA3AF"
              multiline
              numberOfLines={4}
              textAlignVertical="top"
              maxLength={800}
            />

            {errorMsg ? (
              <View style={styles.errorBox}>
                <Ionicons name="alert-circle" size={15} color="#DC2626" />
                <Text style={styles.errorText}>{errorMsg}</Text>
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable
              style={styles.cancelBtn}
              onPress={() => !submitting && onClose()}
              disabled={submitting}
            >
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </Pressable>
            <Pressable
              style={[styles.submitBtn, submitting && { opacity: 0.7 }]}
              onPress={handleSubmit}
              disabled={submitting}
            >
              {submitting ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <Ionicons name="flag" size={15} color="#FFFFFF" />
                  <Text style={styles.submitBtnText}>Submit Report</Text>
                </>
              )}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(26, 18, 14, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    maxHeight: '88%',
    backgroundColor: '#FFFDF9',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#E8DFD5',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#F0E6DC',
    gap: 12,
  },
  headerLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  flagIconBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#FEE2E2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: '#2A1E19',
  },
  subtitle: {
    fontSize: 12,
    color: '#76645B',
    marginTop: 1,
  },
  closeBtn: {
    padding: 4,
  },
  bodyScroll: {
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  qPreviewBox: {
    backgroundColor: '#FBF6F0',
    borderWidth: 1,
    borderColor: '#EADDD1',
    borderRadius: 12,
    padding: 10,
    marginBottom: 14,
  },
  qPreviewLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    color: '#8B786D',
    marginBottom: 4,
  },
  qPreviewText: {
    fontSize: 13,
    color: '#3D2D27',
    lineHeight: 18,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#3D2D27',
    marginBottom: 8,
  },
  reasonsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 16,
  },
  reasonChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#E5D8CE',
    backgroundColor: '#FFFFFF',
  },
  reasonChipActive: {
    backgroundColor: '#FEF2F2',
    borderColor: '#DC2626',
  },
  reasonChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#5C4C44',
  },
  reasonChipTextActive: {
    color: '#B91C1C',
  },
  textArea: {
    minHeight: 96,
    borderWidth: 1,
    borderColor: '#DFD2C7',
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    padding: 12,
    fontSize: 14,
    color: '#2A1E19',
    marginBottom: 10,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 10,
    padding: 10,
    marginTop: 4,
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    color: '#B91C1C',
    fontWeight: '500',
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: '#F0E6DC',
    backgroundColor: '#FAF5EF',
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#DDD0C4',
    backgroundColor: '#FFFFFF',
  },
  cancelBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#5C4C44',
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#DC2626',
  },
  submitBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
